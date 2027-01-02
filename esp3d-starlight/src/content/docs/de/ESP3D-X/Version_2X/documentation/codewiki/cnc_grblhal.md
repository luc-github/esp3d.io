---
title: "cnc_grblhal-Modul"
---

# cnc_grblhal-Modul

## Einführung

Das Modul `cnc_grblhal` ist die grblHAL-spezifische Implementierung der Integrationsschicht für die CNC-Firmware. Es bietet eine vollständige bidirektionale Kommunikation mit einem [grblHAL](https://github.com/grblHAL)-Controller: Parsen seiner Statusberichte und der Antworten in eckigen Klammern, Verwalten der mehrphasigen Startsequenz, Implementieren der Zustandsmaschine für die Zugriffssteuerung auf MPG-Token-Basis und Aktualisieren des beobachtbaren Wertesystems, damit die Weboberfläche in Echtzeit reagiert.

Dies ist eines von drei CNC-Firmware-Zielen im Projekt (`cnc_grbl`, `cnc_fluidnc` und **`cnc_grblhal`**). Alle drei teilen dieselbe abstrakte Schnittstelle, die im `none_target`-Stub deklariert ist, und werden identisch von der Streaming-Engine des [GCode-Hosts](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) und den UI-Ansichten von `grblhal_module` verwendet.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Transportschicht"
        SERIAL[Seriell / USB-Seriell]
        BT[Bluetooth SPP / BLE]
        TCP[Socket-Client]
        WS[WebSocket-Client]
    end

    subgraph "Kernplattform"
        CMD[ESP3DCommands\ndispatch / canSendData]
        VALUES[ESP3DValues\nbeobachtbarer Zustand]
        SETTINGS[ESP3DSettings\nNVS-Konfiguration]
        GCODE_HOST[GCode-Host-Service\nStreaming-Engine]
    end

    subgraph "cnc_grblhal-Modul"
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
        MPG[MPG-Zustandsautomat\nDISCONNECTED → UNKNOWN\n→ PASSIVE → ACTIVE]
        STARTUP[Startsequenz\nPhasen 0-9]
        PARSER[Protokoll-Parser\nprocessStatus / processCommand\ngetType]
        HOMING[Homing-Abfragen\n$22 / $44-$49]
        HISTORY[Nachrichtenverlauf\npthread-mutex-geschützte Deque]
    end

    subgraph "grblHAL-Benutzeroberflächen-Ansichten"
        STATUS_SCR[Status-Ansicht]
        JOG_SCR[Jog-Ansicht]
        FILES_SCR[Dateien-Ansicht]
        PROBE_SCR[Sonden-Ansicht]
        TOOL_SCR[Werkzeugwechsel-Ansicht]
        FW_STATUS[Firmware-Status-Ansicht]
    end

    SERIAL & BT & TCP & WS -->|Rohe Bytes| CMD
    CMD -->|Eingehende Daten| HANDLER
    HANDLER -->|Klassifizierte Daten| PARSER
    PARSER -->|set_value| VALUES
    VALUES -->|Registrierungen| STATUS_SCR & JOG_SCR & FILES_SCR & PROBE_SCR & TOOL_SCR & FW_STATUS
    HANDLER -->|Nachrichten zustellen| CMD
    CMD -->|Ausgehende Daten| SERIAL & BT & TCP & WS
    SETTINGS -->|Abfrageintervall\nMPG-Aktivierungs-Flag| HANDLER
    GCODE_HOST -->|sendGcode-Aufrufe| HANDLER
    HANDLER -->|Flow-Control-Metriken| GCODE_HOST
    HANDLER --> MPG
    HANDLER --> STARTUP
    HANDLER --> HOMING
    HANDLER --> HISTORY
```

---

## Modulstruktur

```
main/target/cnc/grblhal/
├── esp3d_gcode_handler_service.h   — class definition, enums, realtime command constants
└── esp3d_gcode_handler_service.cpp — full implementation
```

Das Modul stellt einen einzigen globalen Singleton bereit:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

---

## Schlüsselkonzepte

### 1. grblHAL-Protokoll

grblHAL erweitert das klassische GRBL-Textprotokoll um zusätzliche Antwort-Tokens, Realtime-Befehlsbytes und Informationsblöcke in eckigen Klammern.

#### Statusberichte

Werden als `<State|field1:val1|field2:val2|...>` ausgegeben — ausgelöst durch `?` (Abfrage) oder automatisch, wenn die automatische Berichterstellung (`$481`) aktiviert ist.

| Feld | Beispiel | Beschreibung |
|-------|---------|-------------|
| State | `<Idle` | Maschinenzustand: Idle, Run, Hold, Jog, Alarm, … |
| `MPos:` | `MPos:0.000,0.000,0.000` | Maschinenposition (bis zu 6 Achsen) |
| `WPos:` | `WPos:0.000,0.000,0.000` | Werkstückposition (bis zu 6 Achsen) |
| `WCO:` | `WCO:0.000,0.000,0.000` | Werkstückkoordinaten-Offset |
| `FS:` | `FS:500,0` | Vorschubgeschwindigkeit und Spindeldrehzahl |
| `Ov:` | `Ov:100,100,100` | Vorschub-/Eilfahrt-/Spindel-Overrides (%) |
| `Pn:` | `Pn:XY` | Aktive Eingangs-Pins |
| `A:` | `A:FM` | Zustände der Zubehörfunktionen |
| `Bf:` | `Bf:35,1024` | Puffer: freie Planner-Blöcke, freie RX-Bytes |
| `SD:` | `SD:50.5,file.nc` | Fortschritt des SD-Auftrags und Dateiname |
| `Ln:` | `Ln:1500` | Aktuelle Zeilennummer |
| `H:` | `H:1,7` | Homing-Status und Achsen-Bitmaske |
| `TLR:` | `TLR:0` | Flag für gesetzten Werkzeuglängen-Referenzpunkt |
| `MPG:` | `MPG:1` | Zustand des MPG-Tokens (grblHAL-spezifisch) |
| `AR:` | `AR:200` | Intervall der automatischen Berichterstellung in ms |

#### Antworten in eckigen Klammern

| Muster | Beschreibung |
|---------|-------------|
| `[VER:...]` | Firmware-Version aus `$I` |
| `[OPT:flags,blocks,bytes]` | Build-Optionen und Puffergrößen aus `$I` |
| `[AXS:N:names]` | Achsenanzahl und Namenszeichenkette aus `$I` |
| `[BOARD:...]` | Board-Name aus `$I` |
| `[NEWOPT:...]` | Erweiterte Optionen — `MPG`- und `SD`-Tags werden ausgewertet |
| `[GC:...]` | Parser-Zustand aus `$G` |
| `[PRB:...]` | Ergebnis der Sonde |
| `[FILE:...]` | SD-Dateieintrag aus der flachen Liste von `$F` |
| `[MSG:ERR:...]` | Firmware-Fehlermeldung |
| `[MSG:INFO:...]` | Firmware-Info-Meldung |
| `[MSG:Pgm End]` | Meldung über Programmende |
| `[MSG:Homed...]` | Meldung über abgeschlossenes Homing |

#### Fehler- und Alarmcodes

grblHAL verwendet numerische Codes: `error:N` (Codes 1–88, 253) und `ALARM:N` (Codes 1–21). Das Modul verwaltet interne Nachschlagetabellen (`grblhal_error_text` / `grblhal_alarm_text`) und formatiert sowohl einen kompakten Status (z. B. `"ERROR:3"`) als auch eine für den Benutzer lesbare Beschreibung für die Benutzeroberfläche.

---

### 2. Konstanten für Realtime-Befehle

Alle Ein-Byte-Realtime-Befehle sind als String-Konstanten im Header definiert. Sie umgehen die Flusskontrolle und benötigen niemals ein Zeilenende oder eine `ok`-Bestätigung.

#### Standard-GRBL-Realtime-Befehle

| Konstante | Byte | Zweck |
|----------|------|---------|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Statusbericht abfragen |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Vorschub anhalten |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Zyklusstart / Fortsetzen |
| `GRBL_RT_SOFT_RESET` | `0x18` | Soft-Reset mit Ctrl-X |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Sicherheitstür umschalten |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Jog abbrechen |
| `GRBL_RT_FEED_100_PERCENT`…`GRBL_RT_SPINDLE_STOP` | `0x90`–`0x9E` | Vorschub-/Spindel-Overrides |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Flutkühlmittel umschalten |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Nebelkühlmittel umschalten |

#### grblHAL-spezifische Realtime-Befehle

| Konstante | Byte | Zweck |
|----------|------|---------|
| `GRBLHAL_RT_STATUS_REPORT_ALL` | `0x87` | Vollständiger Statusbericht inkl. `\|MPG:` und `\|AR:` |
| `GRBLHAL_RT_MPG_MODE_TOGGLE` | `0x8B` | MPG-Token umschalten (**Umschalten — keine Abfrage**) |
| `GRBLHAL_RT_AUTO_REPORTING_TOGGLE` | `0x8C` | Automatische Berichterstellung umschalten (**Umschalten — keine Abfrage**) |
| `GRBLHAL_RT_TOOL_ACK` | `0xA3` | Werkzeugwechsel bestätigen (M6-Ablauf) — wird automatisch von `processStatus()` bei jedem Eintritt in den Zustand Tool gesendet, nur wenn das Handbediengerät senden darf (MPG ACTIVE oder MPG deaktiviert) |

> ⚠️ **Umschalt-Semantik**: `0x8B` und `0x8C` sind Umschaltbefehle, keine Set-/Clear-Befehle. Das Modul liest den aktuellen Zustand über `0x87` aus, bevor es einen dieser Befehle sendet, um zu vermeiden, den konfigurierten Zustand der Steuerung versehentlich umzukehren.

---

### 3. MPG-Zustandsmaschine

grblHAL unterstützt den MPG-Modus (Manual Pulse Generator), in dem mehrere Sender das serielle Bussegment teilen. Nur der Sender, der den **Token** (`|MPG:1`) hält, darf normale (nicht-Realtime-)Befehle senden. Das Modul implementiert eine Zustandsmaschine mit vier Zuständen, um den Token zu verhandeln und zu halten.

#### Zustände

| Zustand | Wert von `server_status` | Bedeutung |
|-------|-----------------------|---------|
| `DISCONNECTED` | `"?"` | Keine Transportverbindung |
| `UNKNOWN` | `"T"` | Transport verbunden; Zustand des MPG-Tokens noch nicht ermittelt |
| `PASSIVE` | `"R"` | Token von einem anderen Sender gehalten; Aneignung läuft |
| `ACTIVE` | `"C"` | Token von diesem Handbediengerät gehalten; volle Kontrolle |

> Bei Transporten ohne MPG (Socket Client, WebSocket, BT BLE) wird die Aneignung des Tokens unterdrückt — das Handbediengerät wird als einziger Sender behandelt und geht direkt in den Zustand `ACTIVE` über.

#### Zustandsübergänge

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED

    DISCONNECTED --> UNKNOWN : Transport wird verbunden\n(resetStartupCommandsSent)

    UNKNOWN --> PASSIVE : MPG:1 empfangen (anderer Sender besitzt das Token)\noder MPG:0 empfangen (MPG-Modus vorhanden)
    UNKNOWN --> ACTIVE : Kein MPG-Feld bei UNKNOWN\n(kein MPG-Modus / einziger Sender)
    UNKNOWN --> DISCONNECTED : 2000ms-Timeout ohne Antwort

    PASSIVE --> ACTIVE : MPG:1 empfangen nach dem Senden von 0x8B\n(Token erhalten)
    PASSIVE --> UNKNOWN : Watchdog ohne Antwort\nmax(300ms, 3x Berichtsintervall)

    ACTIVE --> PASSIVE : MPG:0 empfangen\n(Token verloren)
    ACTIVE --> UNKNOWN : Watchdog ohne Antwort\nmax(300ms, 3x Berichtsintervall)
```

#### Token-Abruf (Zustand PASSIVE)

Solange sich der Zustand `PASSIVE` befindet, sendet `_tickMpgStateMachine()` alle **300 ms** `0x8B`, bis `|MPG:1` in einem eingehenden Statusbericht beobachtet wird. Der Watchdog setzt auf `UNKNOWN` zurück, wenn für `max(300 ms, 3 × reporting interval)` keine Antwort eingeht (a14: ein festes 300 ms löste zwischen zwei `<…>`-Berichten aus, wenn das Berichtsintervall 500 ms oder mehr betrug, und führte die Startsequenz in einer Schleife erneut aus, wobei `$I` in jedem Zyklus erneut gesendet wurde; `esp3d_polling_interval_ms` wird durch `updateReportingInterval()` auf dem aktuellen Stand gehalten). Jede empfangene Zeile zählt als Antwort: `processCommand()` aktualisiert `_mpg_last_response` für jede Zeile, nicht nur für `<…>`-Berichte (2026-12-02: die Berichte, die hinter der ~20-zeiligen `$I`-Antwort in der Warteschlange standen, ließen den Watchdog bei jeder Verbindung auslösen und führten die Startsequenz in einer Schleife erneut aus — Status blieb auf "connecting" hängen). In `ACTIVE` sendet `_tickMpgStateMachine()`, wenn die Hälfte der Watchdog-Verzögerung ohne empfangene Zeile vergeht, ein Keep-Alive-`?` (`sendPingCommand()`, gedrosselt durch `_mpg_ping_ts`), sodass der Watchdog nur auslöst, wenn der Controller auch auf eine direkte Abfrage nicht antwortet — erforderlich, wenn die automatische Berichterstattung deaktiviert ist (`$481=0`) oder während des Homings.

```mermaid
sequenceDiagram
    participant Pendant
    participant grblHAL

    Pendant->>grblHAL: 0x87 (vollständiger Statusbericht)
    grblHAL-->>Pendant: <Idle|MPos:...|MPG:0>
    Note over Pendant: In den Zustand PASSIVE gewechselt, Acquire-Timer zurückgesetzt

    loop alle 300ms, bis MPG:1
        Pendant->>grblHAL: 0x8B (MPG-Token umschalten)
        grblHAL-->>Pendant: <Idle|MPos:...|MPG:1>
        Note over Pendant: In den Zustand ACTIVE gewechselt
    end
```

#### Gating normaler Befehle

Alle normalen (Nicht-Echtzeit-) Befehle durchlaufen `canSendNormalCommand()`:

```cpp
bool canSendNormalCommand() const {
    if (!_mpg_enabled) { return true; }      // MPG disabled → always allow
    return _mpg_state == MpgState::ACTIVE;   // MPG enabled → token required
}
```

Sicherheitsbefehle (`?`, `0x18`, `!`, `~`, `0x85`) umgehen das Gating immer, unabhängig vom MPG-Zustand.

**MPG-Statusbenachrichtigung:** Solange der Zustand `ACTIVE` mit gehaltenem Token gilt (letztes `|MPG:` = `1`), sendet `_tickMpgStateMachine()` alle `GRBLHAL_MPG_NOTIFY_INTERVAL_MS` (5 s) `0x87`, außer während des Homings. grblHAL sendet Statusberichte an alle Verbindungen, sodass die Hauptstream-Clients (ESP3D, WebUI), die bei `MPG:1` nicht abfragen können, `|MPG:1` sehen. Siehe `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.

**Übernahme bei Benutzereingabe:** Der Handler ist ein Nicht-UI-Abonnent des Aktivitätsmanagers (`_onActivityEvent()`, registriert in `begin()`). Eine Benutzereingabe (keine Änderung des Verbindungsstatus) setzt `_user_activity`; `_tickMpgStateMachine()` nimmt dann ein zurückgegebenes Token wieder mit (`takeMpgToken()`) oder startet die Freigabeverzögerung bei Inaktivität neu, solange das Token gehalten wird. `releaseMpgToken()` verwirft eine ausstehende Eingabe (den Druck auf die Geben-Taste selbst). Solange das Token nicht gehalten wird, lautet der Statustext "Read-only, stop OK" (Label 96): Echtzeitbefehle funktionieren weiterhin.

---

### 4. Mehrphasige Startsequenz

Bei jeder neuen Transportverbindung führt der Handler einen mehrphasigen Start aus, um den Controller zu identifizieren, die automatische Berichterstattung zu konfigurieren und die Homing-Einstellungen abzufragen. Die Sequenz ist gegenüber seriellen Transporten (keine Willkommensmeldung beim Öffnen des Ports) sowie TCP/BT (Willkommensmeldung beim Verbinden) robust.

```mermaid
flowchart TD
    START([Neue Transportverbindung]) --> P0

    P0{Phase 0\nTransporttyp erkennen}
    P0 -->|Seriell/USB-seriell/USB CDC| P0S[Status C setzen\n0x87 senden → Phase 7]
    P0 -->|TCP/BT + MPG AUS| P0N[0x87 senden → Phase 7]
    P0 -->|TCP/BT + MPG EIN| P0M[Zu UNKNOWN wechseln\n400ms lauschen → Phase 1]

    P0M --> P1{Phase 1\n400ms abgelaufen?}
    P1 -->|Zustand festgelegt PASSIVE/ACTIVE| P8
    P1 -->|Weiterhin UNKNOWN| P1S[0x87 senden → Phase 2]

    P1S --> P2{Phase 2\nWarten bis MPG-Status stabil}
    P2 -->|Stabil| P8

    P7{Phase 7\nWarten auf AR-Feld\noder 500ms-Timeout}
    P0S & P0N --> P7
    P7 --> P3

    P8{Phase 8 - MPG EIN\nWarten auf ACTIVE-Status}
    P8 -->|Noch nicht ACTIVE| P8
    P8 -->|ACTIVE, AR unbekannt| P7
    P8 -->|ACTIVE, AR bekannt| P3

    P3[Phase 3\n$I senden] --> P4{Phase 4\nWarten auf Antwort auf AXS:}
    P4 --> P5{Phase 5\nAchsenanzahl ≤ 3?}
    P5 -->|Ja - $376 überspringen| P9
    P5 -->|Nein - $376 senden| P6{Phase 6\nWarten auf $376-Antwort}
    P6 --> P9
    P9[Phase 9\n$G + $13 senden\nStart als abgeschlossen markieren\nupdateReportingInterval]
    P9 --> DONE([Start abgeschlossen])
```

#### Phasenübersicht

| Phase | Aktion | Abschluss-Signal |
|-------|--------|-------------------|
| 0 | Transport erkennen; `0x87` senden oder MPG-Listenfenster öffnen | Sofort |
| 1 | (MPG) 400-ms-Listenfenster abwarten | `_mpg_state_ts` abgelaufen |
| 2 | (MPG) Warten, bis sich der MPG-Zustand nach `0x87` stabilisiert hat | `_mpg_state != UNKNOWN` |
| 7 | Warten auf das Feld `\|AR:` im vollständigen Statusbericht | `_ar_status_known` oder 500-ms-Timeout |
| 8 | (MPG) Warten auf den Zustand `ACTIVE` vor token-gesteuerten Abfragen | `_mpg_state == ACTIVE` |
| 3 | `$I` senden | Sofort |
| 4 | Warten auf die Antwort `[AXS:]` | `_fw_info_received` |
| 5 | `$376` (Achsmodus) senden, wenn >3 Achsen, sonst überspringen | Sofort |
| 6 | Warten auf die Antwort `$376` | `_axis_mode_received` |
| 9 | `$G` und `$13` (Berichtseinheit) senden; Startup als abgeschlossen markieren; `$481` konfigurieren | Sofort |

**Änderungen an a14:**

- `handle()` wendet zuerst eine ausstehende Zurücksetzung der Controller-Sitzung an (`gcodeHostService.consumeControllerSessionReset()`), bevor ein Startup-Befehl des Ticks in die Warteschlange eingereiht wird, damit der Purge die wiederholte Sequenz nie verwirft. Die Willkommensmeldung (neue Controller-Sitzung: der Controller hat seinen Puffer verworfen) ruft `gcodeHostService.requestControllerSessionReset()` vor dem Startup-Replay auf; siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- Der USB-CDC-Gerätetransport (`usb_cdc_device`) wird wie seriell / USB-seriell behandelt: grblHAL läuft bereits, keine Willkommensmeldung beim Öffnen des Ports.
- `$13` (`$13=`-Antwort → `report_unit`, `0` mm / `1` inch) gibt die Einheit der Positionen in den Statusberichten an, unabhängig von G20/G21. Ausgehender G-Code wird nicht geparst: Die Weboberfläche sendet `$G` erneut, nachdem sie ihre eigenen modalen Befehle gesendet hat, und wenn die Jog-Ansicht geöffnet wird.

---

### 5. Konfiguration von Auto-Reporting

grblHAL kann Statusberichte automatisch in einem festen Intervall (`$481`, in ms) senden, ohne dass explizite `?`-Abfragen erforderlich sind. Das Modul liest und schreibt diese Einstellung über `updateReportingInterval()`.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: Phase 7: 0x87 senden, um den AR-Status zu ermitteln
    Handler->>grblHAL: 0x87
    grblHAL-->>Handler: <Idle|...|AR:200>
    Note over Handler: _auto_reporting_active = true

    Note over Handler: Phase 9 abgeschlossen - Reporting konfigurieren
    Handler->>grblHAL: $481=200
    Note over Handler: AR bereits aktiv → 0x8C-Umschaltung überspringen

    alt AR war AUS
        Handler->>grblHAL: 0x8C (Aktivierungs-Umschaltung)
        Note over Handler: _auto_reporting_active = true
    end
```

> Wenn die NVS-Einstellung für das Abfrageintervall `0` ist, berührt das Modul weder `$481` noch `0x8C` — die eigene NVS-Konfiguration des Controllers ist maßgeblich.

Wenn `|Bf:` in den Meldungen fehlt, sendet das Modul einmalig `$10=2` (zuvor `$10=3`; einmalig, wieder erlaubt nach einem Controller-Reset): WPos plus Puffer. Gemeldete Werte werden auf 3 Nachkommastellen gerundet, daher kann WPos, berechnet als MPos − WCO, um 0,001 abweichen (zum Beispiel direkt nach `G92 X0`); die Arbeitsposition wird exakt gemeldet, und MPos wird berechnet (WPos + WCO). Der tatsächlich gesendete Wert ist `$10=4098` = 2 + Bit 12 (4096, "Melden beim Homing").

Melden beim Homing: Die Homing-Abfragesequenz endet mit einer `$10`-Abfrage; wenn die Antwort Bit 12 (`GRBLHAL_REPORT_WHEN_HOMING_BIT`) nicht gesetzt hat, schreibt das Modul `$10=V|4096` (andere Bits bleiben erhalten). Ohne dieses Bit sendet grblHAL beim Wechsel nach `Home` einen erzwungenen Report und beantwortet weder `?` noch den Auto-Report, bis der Zyklus endet. Die Einstellung für das Homing-Timeout (`esp3d_homing_timeout`) bleibt erforderlich: `$H` selbst wird erst am Ende des Zyklus bestätigt, und sie ist der Fallback, wenn das Schreiben von `$10` abgelehnt wird.

---

### 6. Befehlspipeline (`sendGcode`)

`sendGcode()` ist der einzige Einstiegspunkt für alle ausgehenden Daten. Es wendet die MPG-Token-Gating an, baut eine `ESP3DMessage` auf und leitet sie über `ESP3DCommands` weiter.

```mermaid
flowchart LR
    CALLER([Aufrufer]) --> SG[sendGcode]

    SG -->|Echtzeit-cmdType| BYPASS[MPG-Gate umgehen]
    SG -->|Normaler cmdType| GATE{canSendNormalCommand?}
    GATE -->|Nein| BLOCK([Blockiert - return false])
    GATE -->|Ja| BYPASS

    BYPASS --> NEWLINE{Zeilenumbruch erforderlich?}
    NEWLINE -->|Ja - Stack-Puffer verwenden| BUF[In 256-Byte-Stack-Puffer\nkopieren + Zeilenumbruch]
    NEWLINE -->|Nein| DIRECT[Daten direkt verwenden]

    BUF & DIRECT --> MSG[ESP3DMessage erstellen\nPriorität, request_id setzen]
    MSG --> DISPATCH[esp3dCommands.dispatch]
    DISPATCH --> TRANSPORT([Aktiver Transport])
```

**Puffer-Beschränkung**: Der Stack-Puffer ist auf 256 Bytes festgelegt (`kSendBufferSize`). Befehle mit mehr als 254 Nutzdatenbytes werden abgelehnt — das liegt weit über jeder realistischen Befehlslänge eines CNC-Handbediengeräts.

---

### 7. Klassifizierung eingehender Daten (`getType`)

Jede von grblHAL empfangene Zeile wird vor dem Routing klassifiziert:

```mermaid
flowchart TD
    DATA([Eingehende Zeile]) --> EMPTY{Leer / nur Leerzeichen?}
    EMPTY -->|Ja| T_EMPTY[empty_line]
    EMPTY -->|Nein| STATUS{Beginnt mit < und endet mit >?}
    STATUS -->|Ja| T_RESPONSE[response]
    STATUS -->|Nein| ACK{'ok' verankert?}
    ACK -->|Ja| T_ACK[ack]
    ACK -->|Nein| COMMENT{"; # oder ( als Präfix?"}
    COMMENT -->|Ja| T_COMMENT[Kommentar]
    COMMENT -->|Nein| GCODE{M/G/T + Ziffernfolge?}
    GCODE -->|Notaus-Treffer| T_EMERGENCY[emergency_command]
    GCODE -->|Normal| T_GCODE[gcode]
    GCODE -->|Nein| DOLLAR{$ als Präfix?}
    DOLLAR -->|Ja| T_ESP[esp_command]
    DOLLAR -->|Nein| RT{Einzelbyte-Echtzeit?}
    RT -->|Ja| T_GCODE2[gcode]
    RT -->|Nein| ERROR{Präfix error: oder ALARM:?}
    ERROR -->|Ja| T_ERROR[error]
    ERROR -->|Nein| BRACKETED{Bekannter Klammer-Token?}
    BRACKETED -->|Ja| T_RESPONSE2[Antwort]
    BRACKETED -->|Nein| T_UNKNOWN[unbekannt]
```

> **`ok`-Verankerung**: Die Prüfung verlangt `ok` an Position 0, gefolgt von Whitespace oder null. Ein Substring-Match würde Dateinamen, die "ok" enthalten, fälschlich als Bestätigungen einstufen und damit die Flusssteuerungs-Guthaben des Streamings beschädigen.

---

### 8. Verarbeitung der Positionsdaten

Statusmeldungen können `MPos`, `WPos` und `WCO` in beliebiger Kombination enthalten. Das Modul ermittelt den fehlenden Satz und übergibt alle drei an `ESP3DValues`.

```mermaid
flowchart TD
    STATUS([Statusbericht]) --> PARSE[MPos / WPos / WCO parsen\njeweils bis zu 6 Achsen]
    PARSE --> LOAD[Gespeicherten WCO aus den Werten laden\nfalls WCO im Bericht fehlt]
    LOAD --> DERIVE{Fehlende Positionen?}
    DERIVE -->|WPos fehlt| CALC_W[WPos = MPos abzüglich WCO\nauf kleinste Achsenzahl begrenzt]
    DERIVE -->|MPos fehlt| CALC_M[MPos = WPos zuzüglich WCO\nauf kleinste Achsenzahl begrenzt]
    DERIVE -->|Beide vorhanden| SKIP[Keine Ableitung erforderlich]
    CALC_W & CALC_M & SKIP --> DISPATCH[Weiterleitung an ESP3DValues\nposition_mx/my/mz/ma/mb/mc\nposition_wx/wy/wz/wa/wb/wc\nwco_x/y/z/a/b/c]
    DISPATCH --> AXES[axis_count aktualisieren\nHoming-Abfragen einplanen]
```

Positionen und WCO übernehmen die Report-Präzision der Firmware (a14): 3 Nachkommastellen in mm, 4 in Zoll (`report_unit` = `1`). `|Pn:` wird nur gemeldet, solange ein Pin aktiv ist; ohne ihn wird `pin_states` einmal geleert, sodass die Weboberfläche veraltete Pins verwirft.

---

### 9. Homing-Abfragen

Nach dem ersten Statusreport, aus dem die Achsenanzahl hervorgeht, plant das Modul eine einmalige sequentielle Abfrage der Homing-Einstellungen:

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: sendHomingQueries(N)\nArmfehler:3 Ignorierfenster = N*2

    Handler->>grblHAL: $22
    grblHAL-->>Handler: $22=3 - _homing_enable_flags = 0x03

    loop für Achse 0 bis N-1
        Handler->>grblHAL: $44+i
        grblHAL-->>Handler: $44+i=<bitmask>
    end

    Note over Handler: _computeHomingValues()\nhoming_cycle_* / homing_single_* an ESP3DValues veröffentlichen
```

`_computeHomingValues()` leitet beobachtbare Werte pro Achse ab:
- **`homing_cycle_X`** = `"1"`, wenn der Achsenbit in einer der Bitmasken `$44–$49` vorkommt UND Bit 0 von `$22` gesetzt ist  
- **`homing_single_X`** = `"1"`, wenn `homing_cycle_X` wahr ist UND Bit 1 von `$22` gesetzt ist

---

### 10. SD-Dateiliste (`$F`)

grblHALs `$F` / `$F+` erzeugt eine **flache Liste**, die mit einem einfachen `ok` endet (kein `[/sd/]`-Endmarker wie bei FluidNC). Das Modul setzt beim Senden ein Flag und fängt das abschließende `ok` ab, um der Dateiansicht ein synthetisches Sentinel zu senden.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL
    participant FilesScreen

    Handler->>grblHAL: $F  (_sd_listing_active = true)
    grblHAL-->>Handler: [FILE:/dir/part.nc SIZE:12345]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: [FILE:/dir/tool.nc SIZE:8765]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: ok
    Note over Handler: _sd_listing_active = false
    Handler->>FilesScreen: firmware_file_entry = "[FILE_LIST_END]"
```

Mount-Punkte-Präfixe werden beim Weiterleiten entfernt: `/sd/dir/x` → `dir/x`, `/dir/x` → `dir/x`.

---

### 11. Nachrichtenverlauf

Fehler- und Informationsmeldungen von grblHAL werden in einer begrenzten `std::deque<FirmwareMessage>` gesammelt (max. 30 Einträge). Der Zugriff wird durch `_message_history_mutex` geschützt, da sowohl die RX-Task (Schreiber) als auch der LVGL-Firmware-Statusbildschirm (Leser) gleichzeitig laufen.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;    // ERR or INFO
    std::string content;
};
```

`getMessageHistory()` gibt eine **Snapshot-Kopie** zurück, die unter der Mutex erstellt wird — die laufende Deque wird niemals an Aufrufer ausgeliefert, die sie über LVGL-Frames hinweg halten könnten.

**Zu wenig Speicher (a14):** Das Aufbauen des Strings und das Einfügen in die Deque sind in `try` / `catch (std::bad_alloc)` eingebettet; bei einem OOM im RX-Task wird die Meldung verworfen und der bisherige Verlauf beibehalten, statt dass `abort()` das Board zurücksetzt.

### 12. Reset vor dem Fortsetzen und Zieleinstellungen (a14)

- `requestResetBeforeResume()` (Sondierung und Werkzeugwechsel-STOP) scharf schaltet die mit den FluidNC- und grbl-Zielen gemeinsame Zustandsmaschine: Solange scharf, wird ein über `sendGcode()` gesendeter Zyklusstart `~` zu `gcodeHostService.resetAll()` + Soft-Reset `0x18`. Jeder Status außer HOLD (oder RUN direkt nach `!`), einschließlich TOOL, löscht ihn. Siehe [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14).
- `sendGcode()` setzt `msg->realtime` anhand des Befehlstyps, den es kennt.
- `$F`-Dateieinträge und der `[FILE_LIST_END]`-Marker werden mit `set_value_wait()` veröffentlicht.
- Neue Zieleinstellungen (gleiche Schlüssel und Standardwerte wie FluidNC, siehe [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14)): `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, `esp3d_<axis>_probe_params`, Jog-Listen mit `mm;…;in;…`-Abschnitten, `esp3d_jog_wheel_sensitivity` (Encoder-Builds).

---

## Klassenreferenz

### `ESP3DGCodeHandlerService`

**Datei**: `main/target/cnc/grblhal/esp3d_gcode_handler_service.h`  
**Globale Instanz**: `esp3dGcodeHandler`

#### Lebenszyklus

| Methode | Beschreibung |
|--------|-------------|
| `begin()` | Liest `esp3d_polling_interval` und `esp3d_mpg_enabled` aus NVS; setzt `_started = true` |
| `handle()` | Wird bei jedem Tick des Host-Tasks aufgerufen; steuert `sendStartupCommands()`, `_tickMpgStateMachine()`, `tickHomingQueries()` |
| `end()` | Setzt alle Zustände zurück; löscht den Nachrichtenverlauf; setzt MPG- und Homing-Zustand zurück |

#### Ausgehende Befehle

| Methode | Beschreibung |
|--------|-------------|
| `sendGcode(data, origin, requestId, cmdType, priority)` | Einheitliche Sendepipeline mit MPG-Gating, Newline-Injektion und Weiterleitung von Meldungen |
| `sendPingCommand()` | Sendet `?` mit normaler Priorität |
| `sendStartupCommands()` | Steuert die mehrphasige Startzustandsmaschine |
| `sendHomingQueries(axis_count)` | Scharf schaltet die Einmal-Abfragesequenz für das Homing |
| `updateReportingInterval(ms)` | Speichert in NVS; sendet `$481=N` und schaltet `0x8C` ggf. um |
| `runMacroFile(path)` | Führt ein SD-Makro aus, indem `$F=<absolute_path>` gesendet wird |

#### Verarbeitung eingehender Daten

| Methode | Beschreibung |
|--------|-------------|
| `getType(data)` | Klassifiziert eine empfangene Zeile als `ESP3DDataType` |
| `processCommand(data)` | Verarbeitet Antworten in Klammern, Fehler, Alarme, Einstellungen und `ok` |
| `processStatus(data)` | Parst `<...>`-Statusberichte; aktualisiert alle Positions- und Zustands-Observables |
| `hasAck(command)` | Gibt `true` für Nicht-Realtime-Befehle zurück (sie erzeugen `ok`) |
| `hasMultiLineReport(data)` | Gibt immer `false` zurück (grblHAL verwendet einzeilige Berichte) |
| `forwardToScreen(command)` | Leitet `M117`-Meldungen an das Observable `status_bar_label` weiter |

#### MPG-Zustandsmaschine

| Methode | Beschreibung |
|--------|-------------|
| `getMpgState()` | Gibt den aktuellen `MpgState` zurück |
| `isMpgEnabled()` | Gibt die NVS-Einstellung zurück |
| `canSendNormalCommand()` | `true`, wenn die MPG deaktiviert ist oder der Zustand `ACTIVE` ist |
| `resetStartupCommandsSent()` | Threadsicher: erhöht den Generierungszähler, um von jedem Task aus einen Start-Reset anzufordern |

#### Streaming-Flusssteuerung (wird von GCode Host verwendet)

| Methode | Rückgabe | Beschreibung |
|--------|--------|-------------|
| `getStreamMaxInFlight()` | `4` | Maximale Anzahl gleichzeitig laufender Zeilen |
| `getStreamPlannerBlocksFree()` | `uint8_t` | Aktueller Wert aus dem Planner-Feld `\|Bf:` |
| `getStreamRxBytesFree()` | `uint16_t` | Aktueller Wert aus dem RX-Byte-Feld `\|Bf:` |
| `getStreamRxBufferSize()` | `1024` | Serielle RX-Ringgröße von grblHAL (harte Obergrenze) |

#### Nachrichtenverlauf

| Methode | Beschreibung |
|--------|-------------|
| `addMessageToHistory(type, content)` | Hängt an die begrenzte Deque an; benachrichtigt den `message_history`-Observable |
| `getMessageHistory()` | Gibt eine Snapshot-Kopie unter Mutex-Schutz zurück |
| `clearMessageHistory()` | Leert die Deque und benachrichtigt den Observable |
| `getMessageCount()` | Gibt die aktuelle Anzahl unter Mutex-Schutz zurück |

#### Statische Hilfsfunktionen

| Methode | Beschreibung |
|--------|-------------|
| `isRealTimeCommand(cmd)` | `true` für alle Ein-Byte-Realtime-Befehle einschließlich `0x87`, `0x8B`, `0x8C` |
| `isSafetyCommand(cmd)` | `true` für `?`, `0x18`, `!`, `~`, `0x85` |
| `parseMCodes(gc_state)` | Gibt die Bitmaske der aktiven M-Codes zurück (M3/M4/M5/M7/M8/M9) |
| `extractWCS(parser_state)` | Extrahiert das aktuelle Werkstückkoordinatensystem (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Extrahiert einen numerischen Wert mit dem angegebenen Buchstabenpräfix |

---

## Wichtige Enumerationen

### `MpgState`

```cpp
enum class MpgState : uint8_t {
    DISCONNECTED = 0,  // No transport — server_status "?"
    UNKNOWN      = 1,  // State not yet determined — server_status "T"
    PASSIVE      = 2,  // Token held by another sender — server_status "R"
    ACTIVE       = 3,  // Token held by this pendant — server_status "C"
};
```

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // Auto-detect: realtime if single byte, else normal
    normal   =  0,  // Requires newline and ok ACK; subject to MPG gate
    realtime =  1,  // Single byte; no newline, no ACK; always passes gate
};
```

### `MCodeMask`

```cpp
enum class MCodeMask : uint8_t {
    M3 = (1 << 0),  // Spindle CW
    M4 = (1 << 1),  // Spindle CCW
    M5 = (1 << 2),  // Spindle OFF
    M7 = (1 << 3),  // Mist coolant
    M8 = (1 << 4),  // Flood coolant
    M9 = (1 << 5),  // Coolant OFF
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1
};
```

## Aktualisierte Observable-Werte

Die folgenden `ESP3DValuesIndex`-Einträge werden von diesem Modul geschrieben und von den grblHAL-UI-Bildschirmen verwendet:

| Observable | Quelle | Beschreibung |
|-----------|--------|-------------|
| `server_status` | MPG-Zustandsmaschine, Willkommensnachricht | Verbindungsstatus: `"?"` / `"T"` / `"R"` / `"C"` |
| `firmware_status` | `processStatus`, Fehler, Alarme | Controller-Zustand oder `"ERROR:N"` / `"ALARM:N"` |
| `last_error_status` | Fehler, Alarme | Für Menschen lesbarer Fehler-/Alarmtext |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | Maschinenpositionen (bis zu 6 Achsen) |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | Arbeitspositionen (bis zu 6 Achsen) |
| `wco_x/y/z/a/b/c` | `processStatus` | Offsets der Arbeitskoordinaten |
| `axis_count` | `processStatus`, `[AXS:]` | Anzahl der erkannten Achsen |
| `axis_names` | `[AXS:N:names]` von `$I` (höchstens 6 Buchstaben) | z. B. `"XYZABC"`, `"XYZU"`. `$376` ist das Bitfeld der Drehachsen, das im Handler (`isRotaryAxis()`) bleibt und kein Observable ist |
| `feed_rate` | `processStatus` `\|FS:` / `\|F:` | Aktueller Vorschub |
| `spindle_speed` | `processStatus` `\|FS:` / `\|S:` | Aktuelle Spindeldrehzahl |
| `feed_override` | `processStatus` `\|Ov:` | Vorschub-Override in % |
| `rapid_override` | `processStatus` `\|Ov:` | Eilgang-Override in % |
| `spindle_override` | `processStatus` `\|Ov:` | Spindel-Override in % |
| `pin_states` | `processStatus` `\|Pn:` | Zeichenkette der aktiven Eingangs-Pins |
| `accessory_states` | `processStatus` `\|A:` | Zeichenkette der Zubehörstatus |
| `homed_state` | `processStatus` `\|H:` | Referenzfahrstatus und Achsen-Bitmaske |
| `tool_length_ref` | `processStatus` `\|TLR:` | Flag für die Werkzeuglängenreferenz |
| `buffer_blocks` | `processStatus` `\|Bf:` | Freie Planner-Blöcke |
| `buffer_bytes` | `processStatus` `\|Bf:` | Freie RX-Bytes |
| `planner_blocks` | `processCommand` `[OPT:]` | Gesamtgröße des Planner-Puffers |
| `job_progress` | `processStatus` `\|SD:` | Fortschritt des SD-Jobs in % |
| `job_filename` | `processStatus` `\|SD:` | Dateiname des SD-Jobs |
| `job_status` | `processStatus` | `"Processing"` / `"Complete"` / `"Idle"` |
| `job_current_line` | `processStatus` `\|Ln:` | Nummer der aktuell ausgeführten Zeile |
| `fw_version` | `processCommand` `[VER:]` | Zeichenkette mit der Firmware-Version |
| `target_fw_info` | `processCommand` `[VER:]` | Wie `fw_version` |
| `board_name` | `processCommand` `[BOARD:]` | Zeichenkette mit dem Boardnamen |
| `fw_has_sd` | `processCommand` `[NEWOPT:]` | `"1"`, wenn eine SD-Karte vorhanden ist |
| `fw_has_mpg` | `processCommand` `[NEWOPT:]` | `"1"`, wenn der MPG-Modus verfügbar ist |
| `parser_state` | `processCommand` `[GC:]` | Vollständige Zeichenkette des Parser-Status |
| `current_unit` | `processCommand` `[GC:]` | `"0"` = mm (G21), `"1"` = inch (G20) |
| `probe_status` | `processCommand` `[PRB:]` | Probenergebnisdaten |
| `firmware_file_entry` | `processCommand` `[FILE:]` / `ok` | Eintrag der SD-Liste oder `[FILE_LIST_END]` |
| `message_history` | `addMessageToHistory` | Inhalt der neuesten Nachricht |
| `homing_cycle_x/y/z/a/b/c` | `_computeHomingValues` | `"1"`, wenn die Achse referenzierbar ist |
| `homing_single_x/y/z/a/b/c` | `_computeHomingValues` | `"1"`, wenn die Einachsen-Referenzierung aktiviert ist |
| `status_bar_label` | `forwardToScreen` (M117) | Text der Statusleiste der Ansicht |

---

## Konfiguration (NVS-Einstellungen)

| Einstellungsindex | Typ | Beschreibung |
|---------------|------|-------------|
| `esp3d_polling_interval` | `uint32_t` | Intervall für automatische Berichte in ms; `0` = Controller-Konfiguration bleibt unverändert |
| `esp3d_mpg_enabled` | `byte` | `0` = MPG deaktiviert; ungleich Null = MPG-Zustandsmaschine aktiv |

---

## Vergleich mit anderen CNC-Zielen

| Funktion | cnc_grbl | cnc_fluidnc | **cnc_grblhal** |
|---------|----------|-------------|-----------------|
| MPG-Token-Maschine | Nein | Nein | Ja (4 Zustände, `0x8B`) |
| Automatische Berichte (`$481`) | Nein | Nein | Ja (`$481` + `0x8C`) |
| Erweiterte Echtzeit | Nein | Nein | Ja (`0x87`, `0x8B`, `0x8C`, `0xA3`) |
| SD-Listenprotokoll | POSIX-Scan (Seite des Handbediengeräts) | `$F` mit Endmarker `[/sd/]` | `$F` flache Liste, einfaches `ok` als Ende |
| Abfrage des Achsenmodus (`$376`) | Nein | Nein | Ja (ABC vs. UVW) |
| Achseninformationen (`[AXS:]`) | Nein | Nein | Ja |
| Erweiterte Optionen (`[NEWOPT:]`) | Nein | Nein | Ja |
| Fehlercodes | 1–38 | 1–38 | 1–88, 253 |
| Alarmcodes | 1–9 | 1–9 | 1–21 |
| Abfragen der Referenzfahr-Einstellungen | Nein | Nein | Ja (`$22`, `$44`–`$49`) |
| Willkommens-Erkennung | `"Grbl"`-Präfix | `"Grbl"`-Präfix | `"Grbl"`-Präfix |
| Startphasen | Einfach | Einfach | 10-phasige Sequenz |

---

## Threadsicherheit

| Ressource | Schutz | Zugriff durch |
|----------|-----------|-------------|
| `_message_history` | `pthread_mutex_t _message_history_mutex` | RX-Tasks (Schreiber), LVGL-Bildschirm (Leser) |
| `_startup_reset_generation` | `std::atomic<uint32_t>` | Beliebiger Task (Schreiber), Host-Task (Leser) |
| Alle anderen Zustände | Nur Host-Task (Single-Writer) | `handle()` wird von einem Task aufgerufen |

Der Reset beim Start verwendet ein **Muster mit einem Generationszähler**: Aufrufer erhöhen den atomaren Zähler aus beliebigen Tasks heraus über `resetStartupCommandsSent()`; der Host-Task vergleicht `_startup_reset_generation` mit `_startup_reset_applied` am Anfang von `sendStartupCommands()` und wendet den Reset zwischen den Phasen an — die Phasenmaschine beobachtet niemals einen halb zurückgesetzten Zustand.

---

## Speicherbeschränkungen

Den [ESP32-Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) des Projekts folgend:

- Alle Sende-Puffer verwenden Stack-Arrays mit fester Größe (`kSendBufferSize = 256`)
- Keine VLA und keine unbegrenzten `std::string` in kritischen Pfaden
- `_message_history` ist auf `MAX_FIRMWARE_MESSAGE_HISTORY = 30` Einträge begrenzt
- `getMessageHistory()` gibt eine Kopie des Snapshots zurück — die live deque wird niemals an Aufrufer weitergegeben, die sie möglicherweise über LVGL-Frames hinaus halten

---

## Verwandte Dokumentation

| Dokument | Beschreibung |
|----------|-------------|
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Kernarchitektur des GCode-Hosts — wie `sendGcode()` und die Flusskontroll-Metriken verwendet werden |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Streaming-Zustandsmaschine, Flusskontrolle, Scheduler |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Transport-Lebenszyklus und `server_status`-Zustandsmaschine |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Nachrichten-Prioritätssystem, das von `sendGcode()` verwendet wird |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | UI-Bildschirm-System — wie die grblHAL-Bildschirme sich für Observables registrieren |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Funktion-×-SKU-Matrix einschließlich des grblHAL-Ziels |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Kompatibilität der Funktionen und Ressourcenbeschränkungen |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, Fragmentierung und Allokationsregeln |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Logging-Makros und Debug-Workflow |
