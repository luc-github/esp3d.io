---
title: "grblHAL-Modul — Ansicht Werkzeugwechsel"
---

# grblHAL-Modul — Ansicht Werkzeugwechsel

## Einführung

Das Modul `grblhal_module_change_tool` implementiert die **Ansicht Werkzeugwechsel** für das Firmware-Ziel grblHAL. Es stellt eine vollständige Benutzeroberfläche für zwei unterschiedliche Operationen der Werkzeugverwaltung bereit:

- **Modus CHANGE** (`T<n> M6`): Steuert das vollständige manuelle Werkzeugwechselprotokoll von grblHAL — liest den Werkzeugwechselmodus (`$341`), sendet den Bewegungsbefehl, wartet auf den pausierten Zustand "TOOL" der Firmware (wird automatisch vom grblHAL-Handler bestätigt), tastet optional die neue Werkzeuglänge mit dem Werkzeugeinsteller ab (`$TPW`, Modi 1-2 von `$341`) und setzt die Bearbeitung anschließend mit Zyklusstart (`~`) fort.
- **Modus SET** (`M61Q<n>`): Aktualisiert das aktuelle Werkzeugregister der Firmware sofort und ohne Bewegung, fordert den Benutzer dann optional auf, das neue Werkzeug auf der Sondenansicht abzutasten.

Die Ansicht ist als untergeordnete Ansicht des [`grblhal_module`](grblhal_module.md) integriert und über den standardmäßigen Ansichtsrouter erreichbar ([`grblhal_module_screen_router`](grblhal_module_screen_router.md)).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph grblhal_module_change_tool
        CT_SCREEN[change_tool_screen.cpp]
        CT_SM[ToolChange-State-Maschine]
        CT_MODE[ToolChangeMode - CHANGE / SET]
        CT_PANEL[PanelComponent\nModus-Umschaltung + Zielwerkzeug]
        CT_POS[Positionsanzeige\nMPos / WPos X·Y·Z]
        CT_STATUS[Statusleiste + Spinner]
        CT_PROBE_PROMPT[Schaltflächen für die Sondenabfrage]
    end

    subgraph UI_Framework
        GENERIC[GenericScreen]
        VBUTTONS[VirtualButtonsComponent]
        PANEL_COMP[PanelComponent]
        INPUT_SCR[inputScreen - numerischer Editor]
    end

    subgraph grblhal_shared_components
        FW_STATUS[FirmwareStatusComponent]
        CONN_STATUS[ConnectionStatusComponent]
        PROBE_SCR[probeScreen]
    end

    subgraph Core_Platform
        VALUES[ESP3DValues - Observable Store]
        GCODE[esp3dGcodeHandler]
        TRANS[ESP3DTranslationService]
    end

    CT_SCREEN --> GENERIC
    CT_SCREEN --> CT_SM
    CT_SCREEN --> CT_PANEL
    CT_SCREEN --> CT_POS
    CT_SCREEN --> CT_STATUS
    CT_SCREEN --> CT_PROBE_PROMPT
    GENERIC --> VBUTTONS
    CT_PANEL --> PANEL_COMP
    CT_SCREEN --> FW_STATUS
    CT_SCREEN --> CONN_STATUS
    CT_SCREEN --> INPUT_SCR
    CT_SCREEN --> PROBE_SCR
    CT_SM --> GCODE
    CT_SCREEN --> VALUES
    CT_SCREEN --> TRANS
```

---

## grblHAL Manuelles Werkzeugwechsel-Protokoll

Die Implementierung des CHANGE-Modus folgt dem [grblHAL Manuelles Werkzeugwechsel-Protokoll](https://github.com/grblHAL/core/wiki/Manual-tool-change-protocol):

```
$341 (single-setting query: tool change mode)
  │
  └─► T<n> M6   (refused if $341 = 4: M6 ignored)
        │
        └─► grblHAL enters "TOOL" paused state
                 │
                 └─► grblHAL handler sends 0xA3 realtime ack (automatic)
                          │
                          └─► User physically installs tool
                                   │
                                   ├─► (Optional, $341 = 1/2) Pendant sends $TPW
                                   │        └─► Tool-setter probe cycles
                                   │
                                   └─► Pendant sends ~ (cycle start)
                                            │
                                            └─► grblHAL returns to IDLE
```

Der Ablauf ist mit der WebUI gemeinsam (ein identischer Ablauf auf beiden Seiten): [`tool_change_webui_pendant_consensus.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/tool_change_webui_pendant_consensus.md).

### Automatisches Ack (grblHAL-Handler)

Das Ack ist Infrastruktur, keine Bildschirmaktion. `ESP3DGCodeHandlerService::processStatus()` sendet `0xA3` bei jedem Eintritt in den im Statusbericht gesehenen Zustand Tool, egal wer das M6 gesendet hat (diese Ansicht, die Konsole, ein Makro, ein Job, die WebUI), auch wenn die Werkzeugwechsel-Ansicht nicht geöffnet ist. Ein Ack pro Verweilen im Zustand Tool (`_tool_ack_sent`, wird durch jeden anderen Zustand und bei der Wiederverbindung gelöscht). Es wird nur gesendet, wenn das CNC-Handbediengerät senden darf (`canSendNormalCommand()`: MPG ACTIVE oder MPG deaktiviert); ein PASSIVES Handbediengerät sendet nichts. Es gibt keine Zuständigkeitszuordnung: Wird die Ansicht geöffnet, während sich die Maschine im Zustand Tool befindet, wird der Ablauf in `WAITING_USER` fortgesetzt, egal wer den Wechsel gestartet hat.

### Werkzeugwechsel-Modus (`$341`)

| `$341` | Verhalten von grblHAL | Ansicht |
|---|---|---|
| 0 | Normaler manueller Wechsel, ohne Touch-off | Keine `$TPW`-Schaltfläche |
| 1 | `$TPW` tastet an der aktuellen Position an | `$TPW`-Schaltfläche, Anleitung *über dem Werkzeulessucher joggen* |
| 2 | `$TPW` fährt von selbst zu G59.3 | `$TPW`-Schaltfläche |
| 3 | Automatischer Touch-off @ G59.3 beim Zyklusstart | Keine `$TPW`-Schaltfläche, Firmware tastet während `COMPLETING` an |
| 4 | M6 wird ignoriert | CHANGE abgelehnt (*M61Q verwenden*) |
| unbekannt | Keine Antwort innerhalb von 3 s oder ein Fehler | Wie bei 2 |

`ESP3DGCodeHandlerService::requestToolChangeModeRead()` setzt `fw_tool_change_mode` auf `"s"` und sendet `$341`; die Antwort `$341=<n>` setzt `"0"`..`"4"`, ein `error:` während der laufenden Anfrage setzt `"?"`.

> **Wichtig**: grblHAL verwendet die Standard-Syntax `T<n> M6`. Die FluidNC-exklusive Form `M6T<n>` wird hier **nicht** verwendet. Siehe [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) für das FluidNC-Gegenstück.

---

## Werkzeugwechsel-Modi

```mermaid
graph LR
    subgraph "Panel Item 0 - Moduswechsel"
        SET["M61Q (SET-Modus)\nM61Q&lt;n&gt; - keine Bewegung\nAktualisiert nur das Werkzeugregister der Firmware"]
        CHANGE["T&lt;n&gt; &gt; (CHANGE-Modus)\nT&lt;n&gt; M6 - vollständiges Protokoll\nPhysischer Werkzeugwechsel erforderlich"]
    end
    SET <-->|"Encoderdruck oder OK-Taste"| CHANGE
```

| Modus | Gesendeter GCode | Bewegung | Protokollschritte | Sondenoption |
|---|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<n>` | Keine | Sofortige Registeraktualisierung | Ja — navigiert über die Sondenabfrage zu [`probeScreen`](grblhal_module_probe.md) |
| **CHANGE** (`T<n> M6`) | `$341`, dann `T<n> M6` | Ja | Vollständiges Protokoll, automatische Bestätigung | Integriertes `$TPW` im Zustand WAITING_USER (`$341` 1/2) |

---

## Zustandsmaschine

Die Ansicht besitzt eine ein-threadige Zustandsmaschine (`ToolChangeState`), die ausschließlich durch Firmware-Status-Callbacks gesteuert wird, die auf dem LVGL-Thread (Core 1) laufen.

```mermaid
stateDiagram-v2
    [*] --> IDLE : create()

    IDLE --> CHECKING_MODE : Button1 (CHANGE-Modus)\nrequestModeThenStart() - $341 gesendet
    IDLE --> SUCCESS : Button1 (SET-Modus)\nexecuteSetCurrentTool() - M61Q gesendet

    CHECKING_MODE --> MOVING_TO_CHANGE : $341 = 0-3 / unbekannt / 3 s\nstartToolChange() - T&lt;n&gt; M6 gesendet
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignoriert)
    CHECKING_MODE --> CANCELLED : Button1 Abbrechen (nichts gesendet)

    MOVING_TO_CHANGE --> WAITING_USER : Firmware-Status enthält "TOOL"\n(Handler bestätigt 0xA3) Timeout abgebrochen
    MOVING_TO_CHANGE --> CANCELLED : Button1 Abbrechen\nabortToolChange() - Soft-Reset

    WAITING_USER --> PROBING : Button0 Probe ($341 1/2)\nsendToolProbe() - $TPW gesendet
    WAITING_USER --> COMPLETING : Button1 Fertig\nZyklusstart ~ gesendet

    PROBING --> WAITING_USER : Firmware kehrt nach beobachteter Bewegung zu "TOOL" zurück
    PROBING --> CANCELLED : Button1 Abbrechen

    COMPLETING --> SUCCESS : Firmware-Status enthält "IDLE"\ncurrent_tool aktualisiert

    SUCCESS --> IDLE : Button1 START erneut
    FAILED --> IDLE : Button1 START erneut
    CANCELLED --> IDLE : Button1 START erneut

    MOVING_TO_CHANGE --> FAILED : ALARM oder 60 s Timeout
    WAITING_USER --> FAILED : ALARM
    PROBING --> FAILED : ALARM oder 60 s Timeout
    COMPLETING --> FAILED : ALARM oder 60 s Timeout
```

### Zustandsbeschreibungen

| Zustand | Beschreibung |
|---|---|
| `IDLE` | Bereit. Bedienfeld und Auswahl des Zielwerkzeugs sind editierbar. Beide Modi verfügbar. |
| `CHECKING_MODE` | `$341` gesendet. Warten auf die Antwort (3 s) vor `T<n> M6`. Abbrechen verfügbar (der Maschine wurde noch nichts gesendet). |
| `MOVING_TO_CHANGE` | `T<n> M6` gesendet. Warten, bis die Firmware den pausierten Zustand "TOOL" erreicht. 60-s-Timeout aktiv. Abbrechen verfügbar. |
| `WAITING_USER` | Firmware im Zustand "TOOL", vom Handler bestätigt. Der Benutzer muss das neue Werkzeug physisch einsetzen. `$TPW` (Sonde, `$341` 1/2 oder unbekannt) und `~` (Fertigstellen) verfügbar. Hinweistext gemäß `$341`. Kein Timeout — benutzergesteuert. |
| `PROBING` | `$TPW` gesendet. Warten, bis der Sondenzyklus des Werkzeugeinstellers abgeschlossen ist. Erkennung, wenn die Firmware den Zustand "TOOL" nach dem Verlassen erneut betritt. 60-s-Timeout aktiv. |
| `COMPLETING` | Zyklusstart `~` gesendet. Warten, bis die Firmware zu "IDLE" zurückkehrt. |
| `SUCCESS` | Vorgang abgeschlossen. `current_tool` auf `target_tool` aktualisiert. Bedienfeld wieder aktiviert. |
| `FAILED` | Vorgang fehlgeschlagen (Alarm, Timeout oder Fehler beim gleichen Werkzeug). Bedienfeld für einen erneuten Versuch wieder aktiviert. |
| `CANCELLED` | Vom Benutzer abgebrochen. Soft-Reset ausgeführt, danach Wiederherstellung (siehe *Alarm- und Fehlerwiederherstellung*): `M61Q<previous_tool>` nur einmal, sobald der Zustand Idle erreicht ist, und nur wenn sich die Werkzeugnummer geändert hat. |

---

## Zusammensetzung der Komponenten

```mermaid
graph TD
    subgraph "GenericScreen - ESP3DScreenType::change_tool"
        SCREEN_OBJ[lv_screen-Wurzel]
        CONTAINER[Drehbarer Container]
        VBTN["VirtualButtonsComponent\n3 hardwarebelegte Tasten"]
    end

    subgraph Untergeordnete Container-Elemente
        HEADER["Kopfzeile der Werkzeugauswahl\nmode_btn + target_btn\nverwaltet von PanelComponent"]
        POS["Positionsanzeige\nMPos X/Y/Z  ·  WPos X/Y/Z\n6 Live-Beschriftungen"]
        STATUS_BAR["Statusleiste\nstatus_label + spinner\nprobe_prompt_container"]
        FW_OVL["FirmwareStatusComponent\n(Overlay)"]
        CONN_OVL["ConnectionStatusComponent\n(Overlay)"]
    end

    CONTAINER --> HEADER
    CONTAINER --> POS
    CONTAINER --> STATUS_BAR
    CONTAINER --> FW_OVL
    CONTAINER --> CONN_OVL
    SCREEN_OBJ --> VBTN
```

### Panel-Elemente

Der `PanelComponent` verwaltet zwei interaktive Elemente im Tool Selector Header:

| Konstante | Panel-Rolle | Standardbezeichnung | Interaktion |
|---|---|---|---|
| `ITEM_ID_MODE` (`panel_id_mode`) | Umschaltbutton für den Modus | `M61Q` oder `T<n> >` | Encoderdruck → schaltet sofort zwischen CHANGE ↔ SET um |
| `ITEM_ID_TARGET` (`panel_id_target`) | Button für das Zielwerkzeug | `T<n>` | Encoderdrehen → erhöhen/verringern · Druck → öffnet den numerischen [`inputScreen`](common_screens.md) (Bereich 0–255) |

Die Encoder-Navigation wechselt den Fokus zwischen diesen beiden Elementen. Im Modus SET lautet die Beschriftung des Mode-Buttons `M61Q`; im Modus CHANGE lautet sie `T<n> >`, wobei `<n>` für `current_tool` steht.

---

## Wert-Registrierungen

Die Ansicht registriert sich bei der Erstellung für die folgenden Observablen von [`ESP3DValues`](values.md) und meldet sich in `prepareForDestruction()` wieder ab:

| Wert-Index | Callback | Zweck |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Liest das Feld `T`, um die Nummer von `current_tool` zu verfolgen |
| `firmware_status` | `on_firmware_status_update` | Hauptantrieb der Zustandsmaschine (Übergänge TOOL / IDLE / ALARM / HOLD) |
| `position_wx` `position_wy` `position_wz` | `on_positions_update` | Aktualisiert die WPos-Anzeige (gedrosselt pro Gruppe) |
| `position_mx` `position_my` `position_mz` | `on_positions_update` | Aktualisiert die MPos-Anzeige (gedrosselt pro Gruppe) |
| `server_status` | `on_connection_status_update` | Verbindungsüberwachung (wird protokolliert; Overlays werden von `ConnectionStatusComponent` behandelt) |
| `fw_tool_change_mode` | `on_tool_change_mode_update` | `$341`-Antwort in `CHECKING_MODE` (`"s"` für ausstehend, `"0"`..`"4"`, `"?"`) |

---

## Drosselung der Positionsanzeige

Positionsaktualisierungen treffen in hoher Frequenz von der Abfrage des Firmware-Status ein. Eine zweistufige Drosselung verhindert übermäßige Neuzeichnungen durch LVGL und stellt gleichzeitig die letztendliche Konsistenz sicher.

```mermaid
flowchart TD
    CB["on_positions_update-Callback\n(einer der 6 Achsenindizes)"] --> WHICH{"WPos oder MPos\nGruppe?"}
    WHICH -->|WPos| WT{"now − last_wpos_ms\n< 250 ms?"}
    WHICH -->|MPos| MT{"now − last_mpos_ms\n< 250 ms?"}

    WT -->|Ja| WP["wpos_update_pending = true\nfrühzeitig zurückkehren"]
    WT -->|Nein| WU["Alle 3 WPos-Beschriftungen\naus dem values store aktualisieren\nlast_wpos_ms = now"]

    MT -->|Ja| MP["mpos_update_pending = true\nfrühzeitig zurückkehren"]
    MT -->|Nein| MU["Update all 3 MPos labels\nfrom values store\nlast_mpos_ms = now"]

    subgraph "Flush-Timer - 300-ms-Periode"
        FT["position_flush_timer_cb"] --> CHECK{"wpos_pending or\nmpos_pending?"}
        CHECK -->|Ja| SYNC["updatePositionDisplay\nall 6 labels from store"]
        CHECK -->|Nein| NOOP["keine Aktion"]
    end
```

**Design-Begründung**: WPos und MPos führen getrennte Zeitstempel und getrennte Flags für ausstehende Vorgänge, weil alle sechs Positions-Callbacks im selben LVGL-Tick ausgelöst werden (durch einen einzigen Firmware-Statusbericht). Ein gemeinsamer Zeitstempel würde die Gruppe benachteiligen, die als zweite ausgelöst wird; ein gemeinsames Flag würde gelöscht, wenn eine Gruppe das Tor passiert, während die andere noch aussteht.

---

## Zuordnung virtueller Buttons

Button-Beschriftungen und Aktivstatus ändern sich dynamisch anhand von `current_state` und dem Firmware-Status. Alle Aktualisierungen laufen über `updateVirtualButtons()`.

| Zustand | Button 0 (links) | Button 1 (Mitte) | Button 2 (rechts) |
|---|---|---|---|
| `IDLE` / `SUCCESS` / `FAILED` / `CANCELLED` | `ok_b` ✓ | `change_b` (nur aktiv, wenn fw=IDLE und gültiger Vorgang) | `back_b` ✓ |
| `CHECKING_MODE` / `MOVING_TO_CHANGE` / `PROBING` / `COMPLETING` | — | `stop_b` Abbrechen | — |
| `WAITING_USER` | `zero_b` $TPW-Sonde (`$341` nur bei 1/2 oder unbekannt) | `play_b` Fertig (~) | — |
| *Warten auf Tasterentscheidung* | deaktiviert | deaktiviert | deaktiviert |

Der mittlere Button ist zusätzlich im CHANGE-Modus deaktiviert, wenn `current_tool == target_tool` (wäre ein Wechsel ohne Wirkung), und solange ein Abbrechen bzw. eine Fehlerwiederherstellung aussteht.

---

## Gesendete GCode-Befehle

Alle Befehle werden über `esp3dGcodeHandler` geleitet (siehe [`cnc_grblhal`](cnc_grblhal.md)):

| Vorgang | Befehl | `ESP3DCommandType` | Priorität |
|---|---|---|---|
| Werkzeugwechselmodus lesen | `$341` (`requestToolChangeModeRead()`) | `normal` | Standard |
| Werkzeugwechsel starten | `T<n> M6` | `normal` | Standard |
| Pause bestätigen (grblHAL-Handler, automatisch) | `0xA3` (`GRBLHAL_RT_TOOL_ACK`) | `realtime` | hoch |
| Taster für den Werkzeugeinsteller | `$TPW` | `normal` | Standard |
| Bearbeitung fortsetzen | `~` (`GRBL_RT_CYCLE_START`) | `realtime` | hoch |
| Abbrechen | `0x18` (`GRBL_RT_SOFT_RESET`) | `realtime` | hoch |
| Werkzeugregister setzen | `M61Q<n>` | `normal` | Standard |
| Wiederherstellung: Werkzeug erneut lesen, sobald Idle | `$G` | `normal` | Standard |
| Zurücksetzen nach Abbrechen/Timeout/Alarm (nur wenn das Werkzeug gewechselt hat) | `M61Q<previous_tool>` | `normal` | Standard |

---

## Navigation zwischen Unteransichten

```mermaid
sequenceDiagram
    participant User
    participant CT as change_tool_screen
    participant IN as inputScreen
    participant PR as probeScreen

    User->>CT: target_btn antippen
    CT->>IN: inputScreen::create(numeric, 0-255)
    IN-->>CT: inputEditorCallback(value)
    CT->>CT: target_tool aktualisiert

    User->>CT: SET-Modus → Button1 START
    CT->>CT: executeSetCurrentTool() - M61Q gesendet
    CT->>CT: showProbePrompt(true)

    User->>CT: "Probe Tool"-Button in der Aufforderung
    CT->>PR: setReturnScreen(change_tool)\nclearResult()\ncreate()
    PR-->>CT: handleProbeScreenReturn()
    CT->>CT: getResult() zugeordnet zu\nSUCCESS / FAILED / SUCCESS(cancelled)
```

Wenn der Benutzer auf "Ignore" in der Abfrage zum Antasten tippt, bleibt der Vorgang `SUCCESS` (M61Q war bereits erfolgreich), ohne die Ansicht zu verlassen.

---

## Umgang mit Timeouts

Ein 60-Sekunden-LVGL-Timer (`TOOL_CHANGE_TIMEOUT_MS = 60 000 ms`) wird erstellt, wenn:
- `T<n> M6` gesendet wird (Zustand `MOVING_TO_CHANGE`)
- `$TPW` gesendet wird (Zustand `PROBING`)
- `~` (Zyklusstart) gesendet wird (Zustand `COMPLETING`)

In `WAITING_USER` läuft kein Timeout. Ein separater 3-s-Timer (`TOOL_CHANGE_MODE_READ_TIMEOUT_MS`) begrenzt `CHECKING_MODE`: Nach Ablauf ist der Modus unbekannt und der Werkzeugwechsel wird fortgesetzt.

Nach Ablauf des 60-s-Timers: `abortToolChange(FAILED, "Timeout", reset)` — Soft-Reset `0x18`, `FAILED` wird sofort angezeigt, danach die unten beschriebene Wiederherstellung.

Der Timeout-Timer wird abgebrochen, wenn:
- Die Firmware den Zustand "TOOL" erreicht (`MOVING_TO_CHANGE` → `WAITING_USER` — von hier aus benutzergesteuert).
- Die Firmware zu `IDLE` zurückkehrt (`COMPLETING` → `SUCCESS`).
- Die Antastung mit `$TPW` abgeschlossen ist (`PROBING` → `WAITING_USER`).
- Der Benutzer abbricht oder ein ALARM eintrifft (`abortToolChange()`).

---

## Wiederherstellung bei Alarm und Fehler

Abbruch, Timeout und Alarm teilen sich eine Wiederherstellungsregel (Konsens §2): `abortToolChange()` sendet den Soft-Reset (nicht nach einem Alarm: die Maschine ist dann bereits angehalten) und setzt `recovery_pending`. Solange sich die Maschine im Zustand ALARM befindet, zeigt die Ansicht *Alarm: unlock required ($X)* und sendet **kein** `M61Q` (G-Code gesperrt → Fehler 9). Sobald die Maschine im Zustand IDLE ist, sendet `startRecoveryRead()` `$G`, und `recovery_timer_cb` liest eine Sekunde später den Parser-Zustand (`TOOL_CHANGE_RECOVERY_READ_MS`; Werte werden nur bei Änderung gemeldet): `M61Q<previous_tool>` wird nur gesendet, wenn sich die Werkzeugnummer der Firmware unterscheidet. Ein Wechsel, der nicht in dieser Ansicht gestartet wurde (`previous_tool_valid` false: Fortsetzung aus dem Zustand Tool), wird nicht rückgängig gemacht. Eine durch das Verlassen der Ansicht unterbrochene Wiederherstellung wird fortgesetzt, wenn die Ansicht erneut geöffnet wird und sich die Maschine im Zustand IDLE befindet.

```mermaid
flowchart TD
    ALARM["FW-Status enthält 'ALARM'"] --> ACTIVE{"Current state is\nan active operation?"}
    ACTIVE -->|Ja| ABORT["abortToolChange(FAILED, no reset)\nrecovery_pending = true"]
    ABORT --> UNLOCK["'Alarm: unlock required ($X)'\nkein M61Q im Alarm"]
    ACTIVE -->|Nein - bereits editierbar| IGNORE["Keine Zustandsänderung"]
    UNLOCK --> IDLE_R["FW zurück zu IDLE ($X)"]
    IDLE_R --> GQ["$G gesendet, Parserzustand 1 s später gelesen"]
    GQ --> CHG{"Werkzeugnummer !=\nprevious_tool?"}
    CHG -->|Ja| M61["M61Q&lt;previous_tool&gt;"]
    CHG -->|Nein| NOP["Kein Befehl"]

    HOLD_TO_IDLE["Vorheriger Zustand: HOLD / TOOL / Fehler\nNeuer Zustand: IDLE"] --> CANCELLED_FAILED{"Zustand ist CANCELLED\noder FAILED?"}
    CANCELLED_FAILED -->|Ja| SAME{"CHANGE-Modus und\naktuell == Ziel?"}
    SAME -->|Ja| FAIL2["FAILED - gleicher Werkzeugfehler"]
    SAME -->|Nein| IDLE_STATE["IDLE - Bereit"]
    CANCELLED_FAILED -->|Nein| IDLE_STATE
```

---

## Lebenszyklus des Bildschirms

```mermaid
flowchart TD
    A["createScreen(ESP3DScreenType::change_tool)"] --> B["changeToolScreen::create()"]
    B --> C["Vorhandene Instanz bereinigen, falls sie existiert"]
    C --> D["Übergang zurücksetzen + Statusflags bereinigen"]
    D --> E["current_tool aus parser_state lesen"]
    E --> F["saved_target_tool wiederherstellen, falls erneut betreten"]
    F --> G["GenericScreen-Konstruktion\n3 Konfigurationen virtueller Buttons"]
    G --> H["createToolSelectorHeader()\nPanelComponent + 2 Elemente"]
    H --> I["createPositionDisplay()\n6 Achsenbeschriftungen"]
    I --> J["createStatusBar()\nstatus_label + spinner\nprobe_prompt_container"]
    J --> K["FirmwareStatusComponent (std::nothrow)"]
    K --> L["ConnectionStatusComponent (std::nothrow)"]
    L --> M["position_flush_timer starten"]
    M --> N["Für 9 Wertindizes registrieren"]
    N --> O["Positionsanzeige aus dem Values-Speicher initialisieren"]
    O --> P["setToolChangeState() - Anfangszustand ermitteln"]
    P --> Q["handleProbeScreenReturn() bei Rückkehr"]
    Q --> R["Bildschirm aktiv - Event-Loop"]

    R --> S{"Benutzer- oder Firmware-Ereignis"}
    S --> R

    R --> T["Zurück oder Übergang ausgelöst"]
    T --> U["prepareForDestruction()\nalle Registrierungen aufheben · Timer löschen · Pointer zurücksetzen"]
    U --> V["cleanup_timer_cb → transition_timer_cb"]
    V --> W["createScreen(next_screen_target)"]
    W --> X["onScreenDestroy()\nKomponenten löschen · screen_instance löschen"]
```

### Ermittlung des Initialzustands

Bei `create()` wird der initiale `ToolChangeState` wie folgt ermittelt:

| Firmware-Status | Bedingung | Initialzustand | Meldung |
|---|---|---|---|
| Enthält `"TOOL"` | Beliebig | `WAITING_USER` | Ausstehender grblHAL-Werkzeugwechsel (vom Handler bereits bestätigt), wird fortgesetzt, wer auch immer ihn gestartet hat; `$341` = letzter gelesener Wert |
| Nicht `"IDLE"` oder nicht verfügbar | Beliebig | `FAILED` | Firmware beschäftigt oder nicht verbunden |
| `"IDLE"` | CHANGE-Modus und `current_tool == target_tool` | `FAILED` | Fehler bei gleichem Werkzeug |
| `"IDLE"` | Sonst | `IDLE` | Bereit |

### Lebenszyklus-Guards

| Guard | Zweck |
|---|---|
| `is_prepared_for_destruction` | Verhindert doppelte Aufrufe von `prepareForDestruction()` |
| `cleanup_executed` | Verhindert die doppelte Ausführung des Cleanup-Timers |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` macro | Setzt beide Flags atomar beim Funktionsaufruf |
| `std::nothrow` bei allen `new` | Fehlgeschlagene Zuweisung wird abgefedert — keine nicht abgefangene Ausnahme im LVGL-Kontext |
| Null- und `lv_obj_is_valid()`-Prüfungen | Sicher nach teilweiser Konstruktion oder nach `prepareForDestruction()` |

---

## Zustanderhaltung beim Wiedereintritt

Der Bildschirm verwendet statisch-lokale Variablen, um den Kontext zu bewahren, wenn zu einer Unteransicht (Eingabeeditor oder Sondenansicht) navigiert und subsequently zurückgekehrt wird:

| Variable | Beibehalten | Gelöscht bei |
|---|---|---|
| `saved_target_tool` | Ja — wird in `prepareForDestruction()` gesetzt | Erfolgreicher Abschluss oder normale IDLE-Wiederherstellung |
| `current_tool` | Ja — statisch | Wird live von `on_parser_state_update` aktualisiert |
| `previous_tool` | Ja — statisch | Bei jedem Aufruf von `startToolChange()` überschrieben (`previous_tool_valid` = true bis zum Erfolg / bis zum Ende der Wiederherstellung) |
| `recovery_pending` | Ja — statisch | Wird von `abortToolChange()` gesetzt, einmalig bei Idle verbraucht (`startRecoveryRead()`) |
| `returning_from_probe` | Ja — statisch | Wird in `handleProbeScreenReturn()` gelöscht |
| `current_mode` | Ja — statisch | Nie gelöscht; bleibt über Sitzungen hinweg bestehen |
| `last_firmware_state` | Ja — statisch | Bei jedem Aufruf von `on_firmware_status_update` aktualisiert |
| `first_init` (lokal statisch) | Nur einmal | Nie — steuert den Zielstandard beim ersten Mal |

---

## Zusammenfassung der Abhängigkeiten

| Modul / Komponente | Rolle | Referenz |
|---|---|---|
| `GenericScreen` | Basisbildschirm, Container, Infrastruktur für virtuelle Tasten | [ui_core](ui_core.md) |
| `PanelComponent` | Modusumschaltung und Auswahl des Zielwerkzeugs mit Encoder-Navigation | [ui_components](ui_components.md) |
| `FirmwareStatusComponent` | Firmware-Status-Overlay am oberen Rand des Containers | [firmware_status](cnc_shared.md) |
| `ConnectionStatusComponent` | Overlay für den Verbindungsstatus | [grblhal_module_connection_status](grblhal_module_connection_status.md) |
| `probeScreen` | Optionale Werkzeiglängenmessung nach dem SET-Modus | [grblhal_module_probe](grblhal_module_probe.md) |
| `inputScreen` | Numerischer Editor für die Zielwerkzeugnummer (0–255) | [common_screens](common_screens.md) |
| `ESP3DValues` | Observabler Store: `firmware_status`, `parser_state`, Positionen | [values](values.md) |
| `esp3dGcodeHandler` | Sendet alle GCode- und Echtzeitbefehle an die Firmware | [cnc_grblhal](cnc_grblhal.md) |
| `ESP3DTranslationService` | Alle für den Benutzer sichtbaren Zeichenketten | [translations](translations.md) |
| `esp3d_screen_type.cpp` | `createScreen()`-Router, der diesen Bildschirm instanziiert | [grblhal_module_screen_router](grblhal_module_screen_router.md) |

---

## Dateireferenz

| Datei | Beschreibung |
|---|---|
| `main/display/cnc/grblhal/screens/change_tool_screen.cpp` | Vollständige Implementierung — Namespace `changeToolScreen` |
| `main/display/cnc/grblhal/screens/change_tool_screen.h` | Öffentliche API: `changeToolScreen::create()` |
| `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` | Bildschirm-Router: bildet `ESP3DScreenType::change_tool` auf `changeToolScreen::create()` ab |

---

## Parallele Implementierungen

Der Werkzeugwechselbildschirm existiert in allen drei CNC-Firmware-Zielen. Die grblHAL-Variante unterscheidet sich durch den grblHAL-spezifischen Echtzeit-Bestätigungsbefehl `0xA3` (vom Handler gesendet), das `$341`-Moduslesen und die Integration der Werkzeugeinstellsonde `$TPW`:

| Ziel | Modul | Wichtigster Unterschied |
|---|---|---|
| **grblHAL** | `grblhal_module_change_tool` *(dieses Dokument)* | `$341` + `T<n> M6` + automatisches 0xA3-Ack + optionales `$TPW` + `~`-Fortsetzung |
| **grbl** | [`grbl_module_change_tool`](grbl_module_change_tool.md) | Gleiche Struktur; andere Echtzeitkonstanten |
| **FluidNC** | [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) | `M6T<n>`-Syntax; andere Logik zur Zustanderkennung |


## a14 Änderungen

- **Ablauf an die WebUI angepasst (2026-11-14, Fix).** Automatisches `0xA3`-Ack im grblHAL-Handler (manueller Ack-Schritt und `WAITING_ACK` entfernt), `$341`-Lesen bei jedem Start (`CHECKING_MODE`: Modus 4 abgelehnt, `$TPW` in den Modi 0/3 ausgeblendet, Hinweise pro Modus), Abbruch / Timeout / Alarm-Wiederherstellung (Soft-Reset, Alarm gemeldet, `$G` erneut gelesen, bedingtes `M61Q`), keine Zuständigkeit (ein Werkzeugwechsel wird fortgesetzt, wer auch immer ihn gestartet hat). Nicht hardwareseitig getestet: `tests/grblhal_test_plan.md` §4.
- **Kein Timeout, solange der Benutzer arbeitet.** Es läuft kein Timeout, solange der Bildschirm darauf wartet, dass der Benutzer das Werkzeug wechselt (`WAITING_USER`); ein neues `TOOL_CHANGE_TIMEOUT_MS` (60 s) startet, wenn die Fortsetzung weitergeht.
- **Fehleranzeige.** Fehler erhalten ein Warnsymbol unter der Meldung (Fehlerfarbe); die Meldung hat eine feste Breite und scrollt, statt von Rand zu Rand zu gehen. Fehlerwerte werden case-insensitiv zugeordnet (`ERROR:<code>` / `Error:…`).
- **Sonde aus dem Werkzeugwechsel.** "User stopped the probe" und "backed out without probing" werden wie "Ignore" gemeldet: M61Q war bereits erfolgreich, nichts wurde abgebrochen. Die von hier geöffnete Sondenansicht misst Z und zeigt einen Hinweis statt `Idle`.
- **Stummschalt-Guard.** `SoundMuteGuard` (RAII) stellt den gespeicherten Stummschaltzustand auf jedem Ausgangspfad von `create()` wieder her (normale Rückkehr, frühzeitige Rückkehr, Ausnahme), damit der Buzzer nie bis zum Neustart stumm bleiben kann.
- Kleine Einheit `mm` / `in` nach den Titeln MPos / WPos (Einheit der gemeldeten Positionen).

UX-Ablauf: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md).

---

## Designdokumente (Repository)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)
