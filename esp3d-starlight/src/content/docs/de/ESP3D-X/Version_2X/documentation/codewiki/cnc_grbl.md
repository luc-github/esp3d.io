---
title: "CNC-GRBL-Modul"
---

# CNC-GRBL-Modul

## Übersicht

Das Modul `cnc_grbl` ist die Firmware-Integrationsschicht für GRBL 1.1 für das PiBot CNC Pendant. Es implementiert die Schnittstelle `ESP3DGCodeHandlerService` speziell für das GRBL-1.1-Protokoll und verarbeitet die bidirektionale Kommunikation mit einem angeschlossenen GRBL-Controller über jeden Übertragungsweg (serielles UART, serielle USB-Schnittstelle, Bluetooth SPP/BLE oder TCP-Socket).

Das Modul ist verantwortlich für:

- **Protokoll-Parsing** — Dekodierung jedes Antworttyps, den GRBL 1.1 erzeugt (Statusberichte, `ok`-Bestätigungen, Fehler-/Alarmcodes, Einstellungen, Parser-Status, Sondenresultate, Firmware-Version)
- **Befehlsausgabe** — Senden von G-Code und GRBL-Realtime-Bytes durch die einheitliche Nachrichten-Pipeline mit korrekter Priorität und Formatierung
- **Verbindungslebenszyklus** — Verwalten einer Startsequenz mit 4 Phasen, die GRBL konfiguriert und die UI-Observables füllt
- **Statusabfrage** — Senden periodischer `?`-Abfragen, da GRBL über keine automatische Berichterstattung auf Firmware-Seite verfügt
- **Integration der Flusssteuerung** — Bereitstellen der Kapazität von Planner-Blöcken und RX-Puffer für die Flusssteuerungs-Gates des Streamings in `cnc_gcode_host_flow`
- **Nachrichtenverlauf** — Pflegen eines threadsicheren Ringpuffers mit Firmware-INFO-/FEHLERMeldungen zur Anzeige in der Firmware-Status-Ansicht

Dieses Modul ist eine von drei CNC-Zielimplementierungen. Die verwandten Varianten finden Sie in [cnc_fluidnc.md](cnc_fluidnc.md) und [cnc_grblhal.md](cnc_grblhal.md). Die abstrakte (null-)Schnittstelle, die jedes Ziel erfüllen muss, befindet sich in `main/target/none/esp3d_gcode_handler_service.h`.

---

## Architektur

### Position im Firmware-Stack

```mermaid
flowchart TD
    subgraph UI["UI-Framework (LVGL - Core 1)"]
        GrblScreens["grbl_module-Ansichten\n(Status, Jog, Sonde, Dateien, change_tool)"]
        SharedScreens["Gemeinsame CNC-Ansichten\n(Hauptansicht, Einstellungen, Makros, Jog, Status)"]
    end

    subgraph Core["Kernplattform"]
        Values["ESP3DValues\n(beobachtbarer Store)"]
        Commands["ESP3DCommands\n(dispatch)"]
        Settings["ESP3DSettings\n(NVS)"]
    end

    subgraph Integration["CNC-Firmware-Integration"]
        GcodeHost["ESP3DGCodeHostService\n(gcode_host)"]
        FlowCtrl["gcodeHostFlow\n(cnc_gcode_host_flow)"]
        GrblHandler["ESP3DGCodeHandlerService\n(cnc_grbl - dieses Modul)"]
    end

    subgraph Transport["Kommunikationstransporte"]
        Serial["Seriell / USB-Seriell"]
        BT["BT-Seriell / BLE"]
        Socket["TCP Socket Client"]
    end

    GrblScreens -->|liest| Values
    SharedScreens -->|liest| Values
    GrblHandler -->|schreibt| Values
    GrblHandler -->|"sendGcode → dispatch"| Commands
    Commands -->|leitet weiter| GcodeHost
    GcodeHost -->|Fluss-Gate| FlowCtrl
    FlowCtrl -->|fragt Kapazität ab| GrblHandler
    GcodeHost -->|sendet Bytes| Transport
    Transport -->|RX-Bytes| GrblHandler
    GrblHandler -->|liest| Settings
```

### Komponentenbeziehungen

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle()
        +end()
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +processCommand(data) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent()
        +updateReportingInterval(interval) bool
        +runMacroFile(path) bool
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +getStreamMaxInFlight() uint8_t
        +addMessageToHistory(type, content)
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory()
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic_uint32
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_stream_rx_buffer_size uint16_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
    }

    class FirmwareMessage {
        +type FirmwareMessageType
        +content string
    }

    class ESP3DGCodeHostService {
        +addStream(path, auth, asMacro) bool
        +process(msg)
    }

    class gcodeHostFlow {
        +gcodeHostFlowCanSendLine(len) bool
        +gcodeHostFlowOnAck()
        +gcodeHostFlowOnLineSent(len)
    }

    class ESP3DValues {
        +set_value(index, value)
        +get_value(index) const char*
    }

    ESP3DGCodeHandlerService "1" --> "0..*" FirmwareMessage : speichert
    ESP3DGCodeHandlerService ..> ESP3DGCodeHostService : addStream-Makros
    ESP3DGCodeHandlerService ..> ESP3DValues : veröffentlicht Status
    gcodeHostFlow ..> ESP3DGCodeHandlerService : fragt Kapazität ab
```

---

## Quelldateien

| Datei | Rolle |
|---|---|
| `main/target/cnc/grbl/esp3d_gcode_handler_service.h` | Öffentliche Schnittstelle, Typdefinitionen, Makros für GRBL-Realtime-Befehle |
| `main/target/cnc/grbl/esp3d_gcode_handler_service.cpp` | Vollständige Implementierung der gesamten Parsing-, Dispatch- und Lifecycle-Logik |

Das globale Singleton ist `esp3dGcodeHandler` (definiert in der `.cpp`).

---

## Referenz zu GRBL-Realtime-Befehlen

Realtime-Befehle sind Einzelbyte-Werte, die ohne Zeilenumbruch und ohne Warten auf ein `ok` gesendet werden. Sie werden sofort vom Interrupt-Handler von GRBL verarbeitet.

```mermaid
mindmap
  root((GRBL-Realtime-Befehle))
    Kern
      ? Statusmeldung 0x3F
      ! Vorschub-Halt 0x21
      ~ Zyklusstart 0x7E
      Ctrl-X Soft-Reset 0x18
    Erweitert
      0x83 Sicherheitstür umschalten
      0x84 Sicherheitstür
      0x85 Jog abbrechen
    Vorschub-Overrides
      0x90 100%
      0x91 +10%
      0x92 -10%
      0x93 +1%
      0x94 -1%
    Eilbewegungs-Overrides
      0x95 100%
      0x96 50%
      0x97 25%
    Spindel-Overrides
      0x99 100%
      0x9A +10%
      0x9B -10%
      0x9C +1%
      0x9D -1%
      0x9E Stopp
    Kühlmittel-Overrides
      0xA0 Flutkühlung umschalten
      0xA1 Nebelkühlung umschalten
```

Alle Konstanten sind als String-Literal-Makros (`GRBL_RT_*`) im Header definiert und werden direkt an `sendGcode()` mit `cmdType = ESP3DCommandType::realtime` übergeben.

---

## Ablauf der Befehlsverteilung

Alle Befehle — ob Realtime oder normal — durchlaufen dieselbe einheitliche Pipeline. Priorität und Befehlsart sind orthogonal: Ein Realtime-Befehl kann entweder eine hohe Priorität haben (z. B. Notaus) oder eine normale Priorität (z. B. die Statusabfrage `?`, die die Reihenfolge der Warteschlange beachten muss).

```mermaid
sequenceDiagram
    participant Caller as Bildschirm / Handler
    participant sendGcode as sendGcode()
    participant Commands as ESP3DCommands::dispatch()
    participant GcodeHost as ESP3DGCodeHostService
    participant FlowCtrl as gcodeHostFlow
    participant Transport as Ausgabe-Transport

    Caller->>sendGcode: data, cmdType, priority
    sendGcode->>sendGcode: Ermitteln, ob needsNewline\nrealtime=false, normal=Zeichenumbruch anhängen, falls nicht vorhanden
    sendGcode->>sendGcode: ESP3DMessage zuweisen\norigin auf Stream setzen, Priorität festlegen
    sendGcode->>Commands: dispatch(msg)
    Commands->>GcodeHost: process(msg)

    alt priority == high
        GcodeHost->>Transport: Sofort weiterleiten, Flow umgehen
    else priority == normal
        GcodeHost->>FlowCtrl: gcodeHostFlowCanSendLine(len)
        FlowCtrl->>FlowCtrl: Anzahl laufender Übertragungen prüfen, max. 4\nPlanner-Blöcke prüfen\nRX-Fenster prüfen
        GcodeHost->>Transport: Senden, wenn die Tore frei sind
    end

    Transport-->>GcodeHost: RX-Antwort
    GcodeHost->>sendGcode: async processCommand(response)
```

### Sicherheit des festen Stack-Puffers

`sendGcode()` verwendet einen 256-Byte-Stack-Puffer (keine Heap-Allokierung, kein VLA), wenn ein Zeilenumbruch angehängt werden muss. Befehle, die länger als 254 Bytes sind, werden mit einem Fehlerlog abgelehnt. Damit werden die Regeln für Speichersicherheit in eingebetteten Systemen erfüllt: eine einzelne begrenzte Allokierung, kein `malloc`, kein `std::string` im heißen Pfad.

---

## Lebenszyklus der Verbindung

### Startsequenz (Zustandsmaschine mit 4 Phasen)

Bei der ersten Verbindung (oder beim Wiederverbinden) führt `sendStartupCommands()` eine sequentielle Initialisierung in 4 Phasen durch. Jeder Aufruf führt eine Phase pro Aufruf weiter, um das Blockieren des LVGL-Tasks zu vermeiden.

```mermaid
stateDiagram-v2
    [*] --> Wait : begin() aufgerufen
    Wait : Warten auf den Controller\nserver_status == C
    Wait --> Phase0 : Statusbericht, Banner oder $I-Antwort

    Phase0 : Phase 0 - Report-Maske\n$10=2\nWPos + Bf in jedem Status
    Phase1 : Phase 1 - Settings-Dump\n$$\nparst $22 homing enable, $13 report unit
    Phase2 : Phase 2 - Parser-Zustand\n$G\nermittelt Einheit G20/G21, WCS, M-Codes
    Phase3 : Phase 3 - Erster Status\n?\nfüllt Positionen + Firmware-Status
    Done : startup_sent = true\nPolling aktiv

    Phase0 --> Phase1 : ok empfangen
    Phase1 --> Phase2 : ok empfangen
    Phase2 --> Phase3 : ok empfangen
    Phase3 --> Done : Status ausgewertet

    Done --> Wait : resetStartupCommandsSent()\nTransport erneut verbunden oder Grbl-Banner
```

**Änderungen bei a14:**

- `handle()` wendet zuerst eine ausstehende Zurücksetzung der Controllersitzung an (`gcodeHostService.consumeControllerSessionReset()`), **bevor** ein Startup-Befehl des Ticks in die Warteschlange eingereiht wird, damit der Purge die erneut abgespielte Startsequenz niemals verwerfen kann. Die Sequenz startet erst, wenn `server_status` `C` ist (Statusbericht, Willkommensbanner oder `$I`-Antwort), wie in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md): Es wird nichts blind an eine stille Leitung gesendet, bei der die Befehle ewig auf ihr `ok` warten würden.
- **`$10=2`** (früher `$10=3`): WPos plus Puffer. Jeder gemeldete Wert wird auf 3 Nachkommastellen gerundet, daher kann eine aus zwei gerundeten Werten berechnete Position (MPos − WCO) um 0,001 abweichen, zum Beispiel direkt nach `G92 X0` bei einer halben Mikrometer-Position. Die Arbeitsposition ist diejenige, die auf null gesetzt und bearbeitet wird, daher wird sie exakt gemeldet; MPos wird berechnet (WPos + WCO).
- **`$13`** im `$$`-Dump gibt die Einheit der Positionen in Statusberichten an (`report_unit`), unabhängig von G20/G21. Ausgehender G-Code wird nicht geparst: Die Weboberfläche sendet `$G` erneut, nachdem sie ihre eigenen modalen Befehle gesendet hat, und wenn die Jog-Ansicht geöffnet wird.
- **Grbl-Banner = neue Sitzung:** Der Controller hat neu gestartet (Hochfahren oder Soft-Reset) und seinen Puffer verworfen. Der Handler ruft `gcodeHostService.requestControllerSessionReset()` auf (der Host verwirft seinen laufenden Zustand und jeden laufenden Job; angewendet im Host-Task, zuerst Purge), danach `resetStartupCommandsSent()`.

#### Threadsichere Zurücksetzung (Muster mit Generationenzähler)

Jeder Task (serieller RX, BT-Verbindung, LVGL-Reconnect-Handler) kann `resetStartupCommandsSent()` jederzeit aufrufen. Die Funktion erhöht nur atomar einen Generationenzähler. Die eigentliche Zurücksetzung (`_startup_commands_sent = false`, `_startup_commands_phase = 0`) wird vom Host-Task am **Anfang** von `sendStartupCommands()` angewendet, zwischen den Phasenübergängen, damit die Phasenmaschine niemals einen halb zurückgesetzten Zustand beobachtet.

```mermaid
sequenceDiagram
    participant AnyTask as Beliebiger Task RX oder LVGL
    participant HostTask as GCode-Host-Task
    participant Handler as esp3dGcodeHandler

    AnyTask->>Handler: resetStartupCommandsSent()\n_startup_reset_generation++
    HostTask->>Handler: sendStartupCommands() im nächsten Tick
    Handler->>Handler: gen != _startup_reset_applied\napplyStartupReset()\nphase=0, sent=false
    Handler->>Handler: Phase 0 senden $10=2
```

---

## Protokoll-Parsing

### Klassifizierung des Datentyps (`getType`)

Bevor eine empfangene Zeile weitergeleitet wird, ruft der Gcode-Host `getType()` auf, um sie zu klassifizieren. Dies entscheidet, ob ein `ok`-Credit freigegeben wird, ob die Zeile an `processCommand()` weitergeleitet wird usw.

```mermaid
flowchart TD
    IN[Empfangene Zeile] --> STRIP[Führende Leerzeichen entfernen]
    STRIP --> EMPTY{Leer oder CRLF?}
    EMPTY -->|ja| T_EMPTY[empty_line]
    EMPTY -->|nein| STATUS{Beginnt mit einer Winkelklammer?}
    STATUS -->|ja| T_RESP[Antwort auf processStatus]
    STATUS -->|nein| ACK{Verankerung am Anfang in Ordnung?}
    ACK -->|ja| T_ACK[ack - gibt Flow-Credit frei]
    ACK -->|nein| COMMENT{Semikolon, Raute oder Klammer?}
    COMMENT -->|ja| T_COMMENT[Kommentar]
    COMMENT -->|nein| GCODE{M, G oder T, gefolgt von einer Zahl?}
    GCODE -->|ja| T_GCODE[gcode]
    GCODE -->|nein| DOLLAR{Beginnt mit einem Dollarzeichen?}
    DOLLAR -->|ja| T_ESP[esp_command]
    DOLLAR -->|nein| RT{Einzelnes Echtzeitzeichen?}
    RT -->|ja| T_GCODE2[gcode]
    RT -->|nein| ERRPFX{Fehler-Doppelpunkt oder ALARM-Doppelpunkt?}
    ERRPFX -->|ja| T_ERR[Fehler]
    ERRPFX -->|nein| GRBLPUSH{Grbl / MSG / GC / PRB / VER / OPT?}
    GRBLPUSH -->|ja| T_RESP2[Antwort]
    GRBLPUSH -->|nein| T_UNK[unbekannt]
```

> **Hinweis zur `ok`-Erkennung**: `getType()` verwendet eine verankerte Prüfung — `ptr[0]=='o' && ptr[1]=='k'` — gefolgt von einer Terminator-Prüfung, und kein `strstr`. Ein Substring-Match würde Datei- oder andere Zeilen, die "ok" enthalten, fälschlich als ACKs einstufen und damit die Verrechnung der Credits der Streaming-Flusskontrolle beschädigen.

### Verarbeitung der Antworten (`processCommand`)

```mermaid
flowchart TD
    CMD[processCommand-Daten] --> OK{Beginnt mit ok?}
    OK -->|ja| RETURN_OK[return true]

    OK -->|nein| STAT{isStatus?}
    STAT -->|ja| PS[processStatus]

    STAT -->|nein| BANNER{Beginnt mit Grbl-Leerzeichen?}
    BANNER -->|ja| CONN[Set connection_status=C\nSet server_status=C\nExtract fw_version\nrequestControllerSessionReset\nresetStartupCommandsSent]

    BANNER -->|nein| ERR{Beginnt mit error:?}
    ERR -->|ja| ERRTBL[grbl_error_text N nachschlagen\nSet firmware_status=ERROR:N\nSet last_error_status=text\naddMessageToHistory ERR]

    ERR -->|nein| ALARM{Beginnt mit ALARM:?}
    ALARM -->|ja| ALARMTBL[grbl_alarm_text N nachschlagen\nSet firmware_status=ALARM:N\naddMessageToHistory ERR]

    ALARM -->|nein| SETTING{Dollar N gleich Wert?}
    SETTING -->|ja| S22{Ist Dollar 22 gleich Homing?}
    S22 -->|ja| HOMING[Setzen von homing_cycle_x/y/z\nhoming_single_x/y/z=0]

    SETTING -->|nein| GC{Beginnt mit Klammer GC und Doppelpunkt?}
    GC -->|ja| PARSER[Setzen von parser_state\nG20/G21 in current_unit extrahieren]

    GC -->|nein| MSG{Beginnt mit Klammer MSG und Doppelpunkt?}
    MSG -->|ja| MSGSTORE[addMessageToHistory INFO\nBei Pgm End job_status=completed setzen]

    MSG -->|nein| PRB{Beginnt mit Klammer PRB und Doppelpunkt?}
    PRB -->|ja| PROBE[probe_status setzen]

    PRB -->|nein| VER{Beginnt mit eckiger Klammer, VER und Doppelpunkt?}
    VER -->|ja| FWVER[Set fw_version\nSet target_fw_info]

    VER -->|nein| OPT{Beginnt mit eckiger Klammer, OPT und Doppelpunkt?}
    OPT -->|ja| FLOWCAP[Set planner_blocks\nSet _stream_rx_buffer_size]

    OPT -->|nein| FWD[forwardToScreen - M117 prüfen]
```

### Auswertung des Statusberichts (`processStatus`)

Ein GRBL-Statusbericht hat die Form:
```
<State|MPos:x,y,z|WCO:x,y,z|FS:feed,spindle|Ov:fo,ro,so|Bf:blocks,bytes|Pn:pins|A:acc>
```
WCO wird von GRBL nur periodisch mitgeteilt; WPos wird abgeleitet, wenn es fehlt, anhand der gespeicherten WCO-Werte.

```mermaid
flowchart TD
    SR[Statusbericht-Zeichenfolge] --> STATE[Zustand zwischen spitzen Klammern\nund erster Pipe extrahieren]
    STATE --> SET_FW[firmware_status setzen\nserver_status=C setzen\nconnection_status=C setzen bei seriellem Transport]

    SR --> MPOS{Pipe, MPos und Doppelpunkt vorhanden?}
    MPOS -->|ja| PM[MPos-Koordinaten in mpos_data parsen]
    MPOS -->|nein| SKIP_MP[mpos_data.present = false]

    SR --> WPOS{Ist ein Doppelpunkt nach WPos vorhanden?}
    WPOS -->|ja| PW[WPos-Koordinaten in wpos_data parsen]

    SR --> WCO{Ist in der Nachricht ein Doppelpunkt nach WCO vorhanden?}
    WCO -->|ja| PWC[WCO in wco_data parsen]
    WCO -->|nein| LOAD[Gespeichertes WCO aus ESP3DValues laden]

    PM & PW & PWC & LOAD --> DERIVE[Fehlende Positionen ableiten\nWPos = MPos - WCO\nMPos = WPos + WCO]

    DERIVE --> DISPATCH_POS[MPos an position_mx/my/mz/ma/mb/mc weiterleiten\nWPos an position_wx/wy/wz/wa/wb/wc weiterleiten\nWCO an wco_x/y/z/a/b/c weiterleiten, falls in der Nachricht vorhanden]

    SR --> FS{Pipe FS Doppelpunkt vorhanden?}
    FS -->|ja| FEEDSPIN[feed_rate und spindle_speed setzen]
    FS -->|nein| FSEP{Pipe F Doppelpunkt und Pipe S Doppelpunkt getrennt?}
    FSEP -->|ja| FEEDSPIN2[Getrennt setzen]

    SR --> OV{Doppelpunkt in Pipe Ov vorhanden?}
    OV -->|ja| OVS[feed_override\nrapid_override\nspindle_override setzen]

    SR --> BF{Doppelpunkt in Pipe Bf vorhanden?}
    BF -->|ja| BFPARSE[buffer_blocks und buffer_bytes setzen\n_stream_planner_blocks aktualisieren\n_stream_rx_bytes für die Flusssteuerung aktualisieren]

    SR --> PN{Doppelpunkt in Pipe Pn vorhanden?}
    PN -->|ja| PINS[pin_states setzen]
    PN -->|nein| NOPINS[pin_states einmal leeren]

    SR --> AC{Ist ein Doppelpunkt in Pipe A vorhanden?}
    AC -->|ja| ACC[accessory_states setzen]

    SR --> LN{Ist ein Doppelpunkt in Pipe Ln vorhanden?}
    LN -->|ja| LINE[job_current_line setzen]

    SR --> AX[axis_count aus der maximal erkannten Achsenzahl setzen]
```

---

## Streaming-Flusskontrolle

GRBL hat auf Firmware-Seite keinen Handshake über `ok` hinaus. Das CNC-Handbediengerät implementiert ein 3-Gate-Modell der Flusskontrolle über `cnc_gcode_host_flow`, um ein Überlaufen des RX-Ringpuffers und der Planer-Warteschlange des Controllers zu vermeiden.

```mermaid
flowchart LR
    SEND[Versuch, eine Zeile\nmit Länge N Bytes zu senden]

    SEND --> INFLIGHT{Ausstehende OKs\n>= max_in_flight 4?}
    INFLIGHT -->|ja| BLOCK1[Block - Obergrenze für unauftragte Daten]

    INFLIGHT -->|nein| PLANNER{Freie Planner-Blöcke\n<= Schwellwert 1?}
    PLANNER -->|ja| BLOCK2[Block - Planner voll]

    PLANNER -->|nein| RXWINDOW{inflight_bytes + N+1\n> rx_buffer_size 128?}
    RXWINDOW -->|ja| BLOCK3[Block - harte Obergrenze für RX]

    RXWINDOW -->|nein| RXFREE{N+1 > rx_bytes_free\naus dem Bf-Feld?}
    RXFREE -->|ja| BLOCK4[Block - RX-Bytes]

    RXFREE -->|nein| SEND_OK[Zeile senden\ngcodeHostFlowOnLineSent]

    ACK[Empfang ok] --> ONACK[gcodeHostFlowOnAck\npending_ok--\ninflight_bytes -= line_len]
```

### Von diesem Modul bereitgestellte Kapazitätswerte

| Methode | Standard | Quelle | Aktualisiert |
|---|---|---|---|
| `getStreamMaxInFlight()` | 4 | Fest codiert | Niemals |
| `getStreamPlannerBlocksFree()` | 15 | `\|Bf:blocks,…\|` | Bei jedem Statusbericht |
| `getStreamRxBytesFree()` | 0 | `\|Bf:…,bytes\|` | Bei jedem Statusbericht |
| `getStreamRxBufferSize()` | 128 | `[OPT:flags,blocks,rx]` | Einmal beim Start über `$I` |

Die `[OPT:]`-Antwort von `$I` (gesendet über `getInitCommand()`) verfeinert die Größe des RX-Puffers anhand des tatsächlichen Compile-Zeitwerts des Boards. Die Gates der Flusssteuerung verwenden diesen Wert als harte Obergrenze, unabhängig davon, was `|Bf:|` meldet.

---

## Reset vor dem Fortsetzen und Positionsgenauigkeit (a14)

- `requestResetBeforeResume()` scharf eine Zustandsmaschine, die sich mit den Zielen FluidNC und grblHAL teilt: Solange sie scharf ist, wird ein Cycle-Start `~`, der über `sendGcode()` gesendet wird, zu `gcodeHostService.resetAll()` + Soft-Reset `0x18`, sodass eine mit `!` angehaltene abgebrochene Sequenz (Sonden- oder Werkzeugwechsel-STOP) niemals fortgesetzt werden kann. Die Zustände finden Sie in [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14).
- `sendGcode()` setzt `msg->realtime` aus dem Befehlstyp, den er kennt, damit der Gcode-Host ihn nicht erneut ableitet.
- Positionen (und WCO) behalten die Berichtsgenauigkeit der Firmware bei: 3 Nachkommastellen in mm, 4 in Zoll (`report_unit` = `1`).
- Ziel-Einstellungen, die in `esp3d_target_settings_defs.inc` hinzugefügt wurden: `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, Sondenparameter pro Achse `esp3d_<axis>_probe_params`, Jog-Listen mit Abschnitten `mm;…;in;…` und `esp3d_jog_wheel_sensitivity` (Encoder-Builds). Dieselben Schlüssel und Standardwerte wie FluidNC: siehe [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14).

---

## Statusabfrage

GRBL meldet nicht automatisch; das CNC-Handbediengerät muss selbst abfragen. Nach Abschluss des Starts sendet `handle()` in dem eingestellten Intervall einen `?`-Befehl.

```mermaid
sequenceDiagram
    participant Tick as handle() bei jedem Takt der Host-Schleife
    participant Handler as esp3dGcodeHandler
    participant HAL as esp3d_hal::millis()
    participant Send as sendGcode Echtzeit normale Priorität

    Tick->>Handler: handle()
    Handler->>Handler: sendStartupCommands(), falls noch nicht ausgeführt
    Handler->>HAL: millis()
    HAL-->>Handler: jetzt
    Handler->>Handler: now - last_ping >= polling_interval?
    alt Intervall abgelaufen
        Handler->>Send: GRBL_RT_STATUS_REPORT
        Send-->>Handler: weitergeleitet
        Handler->>Handler: last_ping = now
    end
```

Das Abfrageintervall wird in NVS gespeichert (`esp3d_polling_interval`) und zur Laufzeit über `updateReportingInterval()` aktualisiert. Realtime-`?`-Befehle verwenden die Priorität **normal**, damit sie die Reihenfolge der ausgehenden Warteschlange einhalten und den G-code-Befehlen des Benutzers nicht zuvorkommen.

---

## Tabellen für Fehler- und Alarmcodes

GRBL 1.1 meldet nur numerische Codes (`error:N`, `ALARM:N`). Menschenlesbare Texte befinden sich ausschließlich auf der Seite des CNC-Handbediengeräts.

### Fehlercodes (`grbl_error_text`)

| Code | Text |
|---|---|
| 1 | Erwarteter Befehlsbuchstabe |
| 2 | Ungültiges Zahlenformat |
| 3 | Ungültige Anweisung |
| 4 | Wert < 0 |
| 5 | Einstellung deaktiviert |
| 6 | Wert < 3 usec |
| 7 | EEPROM-Lesefehler. Standardwerte werden verwendet |
| 8 | Nicht im Leerlauf |
| 9 | G-code-Sperre |
| 10 | Homing nicht aktiviert |
| 11 | Zeilenüberlauf |
| 12 | Schrittfrequenz > 30kHz |
| 13 | Tür prüfen |
| 14 | Zeilenlänge überschritten |
| 15 | Hub überschritten |
| 16 | Ungültiger Jog-Befehl |
| 17 | Einstellung deaktiviert (Laser erfordert PWM) |
| 20 | Nicht unterstützter Befehl |
| 21 | Verstoß gegen eine modale Gruppe |
| 22 | Nicht definierter Vorschub |
| 23 | Befehlswert keine Ganzzahl |
| 24 | Konflikt bei Achsbefehlen |
| 25 | Wort wiederholt |
| 26 | Keine Achswörter |
| 27 | Ungültige Zeilennummer |
| 28 | Wertewort fehlt |
| 29 | Nicht unterstütztes Koordinatensystem |
| 30 | G53 ungültiger Bewegungsmodus |
| 31 | Achswörter nicht zulässig |
| 32 | G2/G3-Bögen erfordern Achswörter |
| 33 | Ungültiges Bewegungsziel |
| 34 | Fehler beim Bogenradius |
| 35 | G2/G3-Bögen erfordern ein Versatzwort |
| 36 | Unbenutzte Wertewörter |
| 37 | G43.1 dynamischer Werkzeuglängenversatz: Achsfehler |
| 38 | Werkzeugnummer > Maximum |

### Alarmcodes (`grbl_alarm_text`)

| Code | Text |
|---|---|
| 1 | Hardlimit ausgelöst |
| 2 | Bewegungsziel überschreitet den Hub |
| 3 | Reset während der Bewegung |
| 4 | Tastfehler (Anfangszustand) |
| 5 | Tastfehler (kein Kontakt) |
| 6 | Homing fehlgeschlagen (Reset) |
| 7 | Homing fehlgeschlagen (Tür geöffnet) |
| 8 | Homing fehlgeschlagen (Ablösen) |
| 9 | Homing fehlgeschlagen (kein Endschalter) |

Nicht korrekt formatierte Antworten (kein numerischer Code nach `error:` oder `ALARM:`) werden als roher Text gespeichert und nicht stillschweigend auf Code 0 abgebildet.

---

## Nachrichtenverlauf

Das Modul behält einen begrenzten Ringpuffer mit Firmware-Meldungen (`[MSG:…]`, `error:N`, `ALARM:N`) für die Ansicht des Firmware-Status.

```mermaid
flowchart LR
    MSG["[MSG:text]"] -->|INFO| ADD
    ERR["error:N"] -->|ERR| ADD
    ALARM["ALARM:N"] -->|ERR| ADD

    ADD["addMessageToHistory\n_message_history_mutex sperren\nDeque push_back\nVorderes Element entfernen, wenn Größe > 30\nentsperren"]

    ADD -->|außerhalb des Locks| NOTIFY["esp3dXValues.set_value\nInhalt von message_history\nBenachrichtigt die LVGL-Ansicht"]

    SCREEN["FirmwareStatusScreen\nLVGL Core 1"] -->|"getMessageHistory()\nSnapshot-Kopie unter Lock"| ADD
```

- **Kapazität**: 30 Nachrichten (die älteste wird verworfen, wenn sie voll ist)
- **Threadsicherheit**: `pthread_mutex_t` schützt das Deque. `set_value()` wird **außerhalb** des Mutex aufgerufen, weil es den Mutex von `ESP3DValues` intern selbst sperrt — beide gleichzeitig zu halten, würde ein Deadlock riskieren.
- **Consumer-API**: `getMessageHistory()` gibt einen `std::vector`-Snapshot zurück (unter Sperre kopiert), damit Aufrufer niemals ein aktives Deque durchlaufen.
- **Speichermangel (a14)**: Das Aufbauen des Strings und das Einfügen in das Deque sind in `try` / `catch (std::bad_alloc)` eingebettet. Bei Speichermangel in der RX-Aufgabe wird die Nachricht verworfen und der bisherige Verlauf beibehalten (Fehlerprotokoll mit freiem Heap und größtem Block), anstatt dass `abort()` das Board zurücksetzt.

---

## Hilfsfunktionen für M-Code und Parser-Status

Das Modul stellt statische Hilfsfunktionen bereit, die von den Ansichten der Benutzeroberfläche des `grbl_module` verwendet werden:

```mermaid
classDiagram
    class StaticUtilities {
        +parseMCodes(gc_state) uint8_t
        +is_mcode_set(mcodes, mask) bool
        +extractWCS(parser_state) const char*
        +extractValue(parser_state, prefix) const char*
        +isRealTimeCommand(cmd) bool
    }

    class MCodeMask {
        <<enumeration>>
        M3 = 0x01 Spindel CW
        M4 = 0x02 Spindel CCW
        M5 = 0x04 Spindel aus
        M7 = 0x08 Sprühkühlung
        M8 = 0x10 Vollkühlung
        M9 = 0x20 Kühlmittel aus
    }
```

| Helper | Zweck |
|---|---|
| `parseMCodes(gc_state)` | Gibt eine Bitmaske der aktiven M-Codes aus der Parser-Statuszeile `[GC:]` zurück |
| `is_mcode_set(mcodes, mask)` | Testet ein einzelnes M-Code-Bit |
| `extractWCS(parser_state)` | Extrahiert das aktive Werkstückkoordinatensystem (G54–G59, G54, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Extrahiert einen numerischen Wert anhand des Präfixzeichens (z. B. `'F'`, `'S'`, `'T'`) |
| `isRealTimeCommand(cmd)` | Gibt true für Einzelbyte-Realtime-Bytes zurück (0x3F, 0x21, 0x7E, 0x18, 0x83–0x85, 0x90–0x9E, 0xA0–0xA1) |

---

## Makro-Ausführung

Die GRBL-Firmware hat keine SD-Karte. Makros sind Dateien, die auf der **SD-Karte des Handbediengeräts** gespeichert sind und vom Gcode-Host gestreamt werden.

```mermaid
sequenceDiagram
    participant Screen as macrosScreen / UI
    participant Handler as esp3dGcodeHandler
    participant GcodeHost as gcodeHostService

    Screen->>Handler: runMacroFile("/macros/mymacro.nc")
    Handler->>Handler: "/sd" dem Pfad voranstellen
    Handler->>GcodeHost: addStream("/sd/macros/mymacro.nc", admin, executeAsMacro=true)
    GcodeHost-->>Screen: Streaming beginnt am Anfang der Skript-Warteschlange
```

Durch das Setzen von `executeAsMacro = true` wird der Stream an den **Anfang** der Skript-Warteschlange gestellt, damit er vor allen anderen in der Warteschlange stehenden Jobs ausgeführt wird.

---

## UI-Bildschirm-Router

Das `grbl_module` registriert seinen eigenen Bildschirm-Router `createScreen()` in `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`. Die gesamte Bildschirm-Erstellung für die GRBL-Variante läuft über diese Funktion. Bildschirme werden, wo möglich, mit den anderen CNC-Varianten geteilt (siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).

```mermaid
flowchart TD
    CS[createScreen-Typ] --> MAIN[main → mainScreen]
    CS --> STATUS[status → statusScreen]
    CS --> JOG[jog → jogScreen]
    CS --> PROBE[probe → probeScreen GRBL-spezifisch]
    CS --> FILES[files → filesScreen CNC-Handbediengerät SD mit file_scan_task]
    CS --> TOOL[change_tool → changeToolScreen GRBL-spezifisch]
    CS --> MACROS[macros → macrosScreen]
    CS --> SETTINGS[settings → settingsScreen]
    CS --> SETTINGS_LIST[settings_list → settingsListScreen]
    CS --> INFO[information → informationScreen]
    CS --> SPLASH[splash → splashScreen]
    CS --> LANG[Sprachen → languagesScreen]
    CS --> BAUD[Baudrate → baudrateScreen]
    CS --> CONN[Verbindungsstatus → connectionStatusScreen]
    CS --> POLL[Abfrage → pollingScreen]
    CS --> SCAN[scan_bt / wifi_scan / server_scan abhängig von Build-Flags]
```

### GRBL-spezifische Bildschirme

| Bildschirm | Datei | Wichtigster Unterschied zu den verwandten Bildschirmen |
|---|---|---|
| `filesScreen` | `grbl/screens/files_screen.cpp` | Scannt die **SD-Karte des Handbediengeräts** mit `file_scan_task` + `dirent`; keine Dateiliste der Firmware |
| `probeScreen` | `grbl/screens/probe_screen.cpp` | Liest den `probe_status`-Wert, der vom `[PRB:]`-Parser gesetzt wird |
| `changeToolScreen` | `grbl/screens/change_tool_screen.cpp` | Werkzeugwechsel über Ignorieren oder Sondensequenz; keine Werkzeugtabelle auf Firmware-Seite |

---

## Wichtigste Unterschiede zu verwandten Zielen

| Funktion | cnc_grbl (dieses Modul) | [cnc_fluidnc](cnc_fluidnc.md) | [cnc_grblhal](cnc_grblhal.md) |
|---|---|---|---|
| Statusmeldung | `?` in Intervallen abfragen | Automatische Meldung (kein Polling erforderlich) | `?` in Intervallen abfragen |
| Dateien auf der SD-Karte | Nur SD-Karte des Handbediengeräts | SD-Karte der Firmware (FluidNC-Web-FS) | SD-Karte der Firmware (grblHAL) |
| Homing | Nur `$H` für alle Achsen über `$22` | Pro Achse konfigurierbar | Pro Achse konfigurierbar |
| Fehlerformat | `error:N` numerisch | `error:N` gleich | `error:N` gleich |
| Alarmformat | `ALARM:N` numerisch | `[MSG:ERR …]` erweitertes Format | `ALARM:N` gleich |
| Parserstatus-Abfrage | `$G` liefert `[GC:…]` | `$G` liefert `[GC:…]` | `$G` liefert `[GC:…]` |
| Kapazität des RX-Puffers | 128 B standardmäßig, verfeinert durch `[OPT:]` | Größerer WebSocket-Framing | Konfigurierbar |
| Initialisierungsbefehl beim Start | `$I` über `getInitCommand()` | `$I` | `$I` |
| Mehrzeilige Meldungen | Nicht verwendet | Nicht verwendet | Für einige Antworten verwendet |
| Makro-Ausführung | Wird von der SD-Karte des Handbediengeräts gestreamt | Befehl zur Ausführung auf der SD-Karte der Firmware | Befehl zur Ausführung auf der SD-Karte der Firmware |

---

## Veröffentlichte beobachtbare Werte

Dieses Modul schreibt bei jedem Status-Parse-Zyklus in `ESP3DValues`. Eine vollständige Referenz zum beobachtbaren Speicher finden Sie in [values.md](values.md).

| ESP3DValuesIndex | gesetzt von | Auslöser |
|---|---|---|
| `firmware_status` | `processStatus`, `processCommand` | Zustand aus Statusmeldung, Fehler, Alarm |
| `server_status` | `processStatus`, Banner, `$I`-Antwort | Gültiger Status, `Grbl `-Banner oder `$I`-Antwort |
| `connection_status` | `processStatus`, Banner, `$I`-Antwort | Serielle / UART-Ext-Übertragung bestätigt |
| `report_unit` | `processCommand` | `$13=` im `$$`-Dump (`0` mm, `1` Zoll) |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | `\|MPos:` im Status |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | `\|WPos:` oder abgeleitet |
| `wco_x/y/z/a/b/c` | `processStatus` | `\|WCO:`, wenn in der Nachricht vorhanden |
| `axis_count` | `processStatus` | Maximale Anzahl ermittelter Achsen in den Positionen |
| `feed_rate` | `processStatus` | `\|FS:` oder `\|F:` |
| `spindle_speed` | `processStatus` | `\|FS:` oder `\|S:` |
| `feed_override` | `processStatus` | `\|Ov:` Feld 0 |
| `rapid_override` | `processStatus` | `\|Ov:` Feld 1 |
| `spindle_override` | `processStatus` | `\|Ov:` Feld 2 |
| `buffer_blocks` | `processStatus` | `\|Bf:` Feld 0 |
| `buffer_bytes` | `processStatus` | `\|Bf:` Feld 1 |
| `pin_states` | `processStatus` | `\|Pn:`; einmal gelöscht, wenn das Feld nicht vorhanden ist (alle Pins gelöst) |
| `accessory_states` | `processStatus` | `\|A:` |
| `job_current_line` | `processStatus` | `\|Ln:` |
| `fw_version` | `processCommand` | `[VER:]` oder `Grbl `-Banner |
| `target_fw_info` | `processCommand` | `[VER:]` oder `Grbl `-Banner |
| `planner_blocks` | `processCommand` | `[OPT:]` |
| `parser_state` | `processCommand` | `[GC:]` |
| `current_unit` | `processCommand` | G20/G21 in `[GC:]` |
| `homing_cycle_x/y/z` | `processCommand` | Einstellung `$22=` |
| `homing_single_x/y/z` | `processCommand` | `$22=` bei GRBL immer `"0"` |
| `probe_status` | `processCommand` | `[PRB:]` |
| `last_error_status` | `processCommand` | `error:N` oder `ALARM:N` |
| `job_status` | `processCommand` | `[MSG:Pgm End]` |
| `message_history` | `addMessageToHistory` | Beliebige INFO/ERR-Nachricht |
| `status_bar_label` | `forwardToScreen` | `M117`-Befehl |

---

## Verwandte Dokumentation

- [cnc_fluidnc.md](cnc_fluidnc.md) — FluidNC-Firmware-Integration (verwandtes Ziel)
- [cnc_grblhal.md](cnc_grblhal.md) — grblHAL-Firmware-Integration (verwandtes Ziel)
- [gcode_host.md](gcode_host.md) — Streaming-Pipeline und Architektur der Flusssteuerung
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — Implementierung der Flusssteuerung mit 3 Gates
- [values.md](values.md) — Beobachtbarer Speicher `ESP3DValues`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Lebenszyklus der Übertragung und Modell des Verbindungsstatus
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — GCode-Host-Kern und Aufteilung des CNC-Flusses
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — Details zur Streaming-Zustandsmaschine
- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Übersicht über das UI-Bildschirm-System
