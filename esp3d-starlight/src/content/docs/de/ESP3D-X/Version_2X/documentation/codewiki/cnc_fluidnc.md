---
title: "cnc_fluidnc"
---

# cnc_fluidnc

## Einführung

`cnc_fluidnc` ist die **FluidNC-spezifische Integrationsschicht der CNC-Firmware**. Sie implementiert `ESP3DGCodeHandlerService` — den einzigen Ansprechpartner zwischen dem generischen [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)-Kern und dem FluidNC-Firmwareprotokoll.

Ihre Aufgaben sind:

- Klassifizieren und Weiterleiten eingehender Firmware-Bytes (Status, `ok`, Fehler, Alarme, Meldungen, Dateieinträge, Konfigurationswerte).
- Parsen von Statusmeldungen im Format `<State|MPos:|WPos:|WCO:|FS:|Ov:|Pn:|Bf:|SD:…>` und Übergeben der dekodierten Werte an [ESP3DValues](values.md).
- Verwalten einer Startsequenz mit 6 Phasen (Abfrageintervall, Planner-Blockgröße, Report-Maske, Prüfung der SD-Karte, Report-Einheit und Parserzustand, anfängliche Statusabfrage), die erst gestartet wird, wenn der Controller bestätigt ist.
- Planen von Abfragen zur Homing-Fähigkeit pro Achse (`$/axes/x/homing/cycle`, `$/axes/x/homing/allow_single_axis`), jeweils ein Befehl pro UI-Tick, um das Übertragen nicht zu überfluten.
- Pflegen eines threadsicheren Ringpuffers für die Meldungsverlauf von `[MSG:ERR:]`- und `[MSG:INFO:]`-Firmwaremeldungen, der vom [firmware_status_screen](firmware_status.md) verwendet wird.
- Bereitstellen von Flow-Control-Parametern (`planner_blocks_free`, `rx_bytes_free`, `max_in_flight`), die von [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) bei jeder TX-Gate-Prüfung verwendet werden.

**Quelldateien:**
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.h`
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.cpp`

**Globale Instanz:** `esp3dGcodeHandler` (verwendet von der gcode-host-Aufgabe und der UI-Schicht).

---

## Architekturübersicht

`cnc_fluidnc` liegt zwischen dem generischen [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)-Kern und der FluidNC-Firmware und übersetzt in beide Richtungen. Es wird zur **Übersetzungszeit** über CMake ausgewählt — pro Firmware-Ziel wird genau ein CNC-Handler kompiliert.

```mermaid
graph TD
    subgraph transport["Kommunikationstransporte"]
        SER[serial_client]
        USB[usb_serial]
        BT[bluetooth_serial]
        BLE[bluetooth_ble]
        SOCK[socket_client]
        WS[websocket_client]
    end

    subgraph gcode_host_core["gcode_host (core)"]
        GH[ESP3DGCodeHostService\nesp3d_gcode_host_service.cpp]
        XS[ESP3DXStream\nesp3d_x_stream.cpp]
        FLOW[cnc_gcode_host_flow\nesp3d_gcode_host_flow.cpp]
    end

    subgraph cnc_fluidnc["cnc_fluidnc (dieses Modul)"]
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
    end

    subgraph values["Core - ESP3DValues"]
        EV[esp3dXValues]
    end

    subgraph ui["UI - FluidNC-Ansichten"]
        FSS[firmware_status_screen]
        JSC[jog_screen]
        SSC[status_screen]
        PSC[probe_screen]
        FFS[files_screen]
    end

    FluidNC["FluidNC-Firmware"] -->|UART / TCP / BT / BLE| transport
    transport -->|Rohe Bytes| GH
    GH -->|processCommand / getType / hasAck| HANDLER
    HANDLER -->|set_value| EV
    EV -->|Abonnements| ui
    HANDLER -->|getStreamPlannerBlocksFree\ngetStreamRxBytesFree| FLOW
    FLOW -->|gcodeHostFlowCanSendLine| GH
    HANDLER -->|sendGcode → dispatch| GH
```

## Position des Moduls im Build

CMake wählt pro Build genau eine Datei `esp3d_gcode_handler_service.cpp` über die Option `TARGET_FW_*` aus. Der Handler-Vertrag (Methodennamen und Signaturen) ist für alle Ziele gleich; nur die Parsing-Logik unterscheidet sich.

| CMake-Ziel | Handler | Firmware |
|---|---|---|
| `TARGET_FW_FLUIDNC` | `main/target/cnc/fluidnc/` | FluidNC (dieses Modul) |
| `TARGET_FW_GRBL` | `main/target/cnc/grbl/` | grbl |
| `TARGET_FW_GRBLHAL` | `main/target/cnc/grblhal/` | grblHAL |
| `TARGET_FW_NONE` | `main/target/none/` | Permissive Weiterleitung |

---

## Wichtige Typen

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // auto-detect from content
    normal   =  0,  // standard G-code / $ command, appends \n, expects ok
    realtime =  1,  // single-byte realtime, no \n, no ACK expected
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1,
};
```

### `FirmwareMessage`

Gespeichert im Ringpuffer, der von `getMessageHistory()` zurückgegeben wird.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;
    std::string         content;
};
constexpr size_t MAX_FIRMWARE_MESSAGE_HISTORY = 30;
```

### `MCodeMask`

Bitmaske, die von `parseMCodes()` zurückgegeben wird, um aktive Spindel-/Kühlmittelzustände aus dem `[GC:]`-Parserstatus zu erkennen.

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

### GRBL-Realtime-Befehlsmakros

Einzelzeichen-String-Literale zur Verwendung mit `sendGcode(..., ESP3DCommandType::realtime)`. Im Header definiert, sodass alle FluidNC-bezogenen Module dieselben Konstanten ohne einen separaten Include verwenden.

| Makro | Byte | Aktion |
|---|---|---|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Statusbericht anfordern |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Vorschub anhalten |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Fortsetzen / Zyklusstart |
| `GRBL_RT_SOFT_RESET` | `0x18` | Ctrl-X Soft-Reset |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Jog abbrechen |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Sicherheitstür umschalten |
| `GRBL_RT_FEED_100_PERCENT` | `0x90` | Vorschuboverride 100% |
| `GRBL_RT_FEED_INC_10` … `GRBL_RT_FEED_DEC_1` | `0x91`–`0x94` | Vorschub ±10% / ±1% |
| `GRBL_RT_RAPID_100_PERCENT` … `GRBL_RT_RAPID_25_PERCENT` | `0x95`–`0x97` | Eilfahrt 100 / 50 / 25% |
| `GRBL_RT_SPINDLE_100_PERCENT` … `GRBL_RT_SPINDLE_STOP` | `0x99`–`0x9E` | Spindel-Overrides |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Flutkühlung umschalten |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Nebelkühlung umschalten |

---

## Klassenreferenz — `ESP3DGCodeHandlerService`

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle() void
        +end() void
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +runMacroFile(absolute_path) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +hasMultiLineReport(data) bool
        +processCommand(data) bool
        +forwardToScreen(command) bool
        +isRealTimeCommand(cmd) bool$
        +updateReportingInterval(interval) bool
        +getInitCommand() const char*
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent() void
        +requestResetBeforeResume() void
        +requestToolChangerScan() void
        +sendHomingQueries(axis_count) bool
        +getStreamMaxInFlight() uint8_t
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +parseMCodes(gc_state) uint8_t$
        +is_mcode_set(mcodes, mask) bool$
        +extractWCS(parser_state) const char*$
        +extractValue(parser_state, prefix) const char*$
        +addMessageToHistory(type, content) void
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory() void
        +getMessageCount() size_t
        +started() bool
        -_started bool
        -_startup_commands_sent bool
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic~uint32_t~
        -_startup_reset_applied uint32_t
        -_homing_query_axes_total uint8_t
        -_homing_query_axis_idx uint8_t
        -_homing_query_step uint8_t
        -_homing_queries_sent bool
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_ignore_invalid_statement_count uint8_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
        -_reset_before_resume atomic~ResetBeforeResume~
        -_tool_changer_scan atomic~ToolChangerScan~
        -_tool_changer_found bool
        -scanToolChangerLine(data) bool
        -resetToolChangerScan() void
        -tickHomingQueries() void
        -applyStartupReset() void
        -isStatus(data) bool
        -processStatus(data) bool
        -extract_value_between(src, start, end, out, max) bool
    }
```

---

## Lebenszyklus

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant H as esp3dGcodeHandler
    participant GH as gcodeHostService
    participant FW as FluidNC

    App->>H: begin()
    Note over H: Liest esp3d_polling_interval aus NVS\n_started = true

    loop Jeder Tick des gcode_host-Tasks (~10 ms)
        GH->>H: handle()
        H->>H: sendStartupCommands() [Phasen 0-5]
        H->>H: tickHomingQueries() [ein Befehl pro Tick]
    end

    FW-->>GH: Rohe Bytes
    GH->>H: getType(data)
    GH->>H: processCommand(data)
    H->>H: set_value() auf ESP3DValues

    App->>H: end()
    Note over H: _started = false\nLöscht den Nachrichtenverlauf
```

---

## Startsequenz

`sendStartupCommands()` durchläuft 6 Phasen, eine pro Aufruf von `handle()`. Jede Phase sendet genau einen Befehl und kehrt sofort zurück — sie blockiert nicht.

```mermaid
flowchart TD
    START(["begin() aufgerufen\n_started = true"])
    WAIT{"server_status == C?\n(Statusbericht, Banner oder $I-Antwort)"}
    P0["Phase 0\n$Report/Interval=N\n(wird übersprungen, wenn die Abfrage deaktiviert ist)"]
    P1["Phase 1\n$planner_blocks"]
    P2["Phase 2\n$10=2\n(WPos + Pufferberichtsmaske)"]
    P3["Phase 3\n$SDCARD\n(SD-Karten-Test)"]
    P4["Phase 4\n$report_inches + $G\n(Berichtseinheit, Parserstatus - G20/G21, WCS)"]
    P5["Phase 5\n? (Echtzeitstatus)\n_startup_commands_sent = true"]
    DONE(["Start abgeschlossen\nHeap-Meilenstein protokolliert"])

    START --> WAIT -->|ja| P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> DONE
    WAIT -->|nein| START
```

**Warten auf den Controller (a14):** `handle()` wendet zuerst eine ausstehende Zurücksetzung der Controllersitzung an (`gcodeHostService.consumeControllerSessionReset()`), **bevor** ein Startbefehl des Ticks in die Warteschlange gereiht wird, damit der Purge die wiederholte Startsequenz nie verwerfen kann. Die Sequenz startet erst, wenn `server_status` `C` ist (ein Statusbericht, das Willkommensbanner oder die `$I`-Antwort hat den Controller bestätigt), wie in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) beschrieben. Nichts wird blind in eine stille Zeile gesendet, in der die Befehle ewig auf ihr `ok` warten würden.

**`$10=2` (a14, war `$10=3`):** WPos plus Pufferzustand (`|Bf:` wird von der Flusssteuerung benötigt). Der Bericht rundet jeden Wert auf 3 Nachkommastellen, daher kann eine aus zwei gerundeten Werten berechnete Position (MPos − WCO) um 0.001 abweichen (zum Beispiel nach `G92 X0` bei einer Position mit halber Mikroner). Die Arbeitsposition ist diejenige, die genullt und bearbeitet wird, daher wird sie exakt gemeldet; MPos wird berechnet (WPos + WCO) und kann stattdessen die ±0.001 zeigen.

**`$report_inches` (a14):** fragt die Einheit der Positionen in Statusberichten ab (`$/report_inches=true|false`, gespeichert in `report_unit`), die unabhängig von der Arbeitseinheit G20/G21 ist. Siehe [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

**Willkommensbanner = neue Sitzung (a14):** Das Banner `Grbl …[FluidNC` bedeutet, dass FluidNC seine Sitzung neu gestartet hat (Soft-Reset oder Neustart): Sitzungseinstellungen wie `$Report/Interval` gehen verloren. Der Handler ruft `gcodeHostService.requestControllerSessionReset()` auf (der Controller hat seinen Puffer verworfen, daher verwirft der Host seinen Zustand laufender Vorgänge und jeden laufenden Auftrag; angewendet im Host-Task, zuerst Purge), dann `resetStartupCommandsSent()`, um die Startsequenz und die Homing-Abfragen zu wiederholen, und `resetToolChangerScan()`. Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

**Reset-Handshake (§2.14):** Ein beliebiger Task (Transport-RX, LVGL-Reconnect) ruft `resetStartupCommandsSent()` auf, das `_startup_reset_generation` atomar erhöht. Der Host-Task verbraucht den Zähler in `sendStartupCommands()` zwischen zwei Phasen, sodass die Phasenmaschine niemals einen halb zurückgesetzten Zustand beobachtet. Der eigentliche Reset wird ausschließlich vom Host-Task durch `applyStartupReset()` angewendet.

---

## Homing-Abfragen

Sobald die Startsequenz abgeschlossen ist (ihre letzte Phase sendet `?`, daher plant der folgende Statusbericht sie) und die Achsenzahl bekannt ist, plant `sendHomingQueries()` pro Achse Abfragen zur Homing-Fähigkeit. `tickHomingQueries()` arbeitet sie **einen Befehl pro `handle()`-Tick** ab, um eine Überlastung des Transports zu vermeiden.

```mermaid
flowchart TD
    SR["processStatus() erkennt axis_count > 0"]
    SHQ["sendHomingQueries(axis_count)\nIgnore-Fenster aktivieren: _ignore_invalid_statement_count = axis_count * 2\n_homing_query_axes_total = axis_count"]
    TICK["tickHomingQueries() - wird bei jedem handle()-Tick aufgerufen"]
    STEP0["Schritt 0: $/axes/x/homing/cycle"]
    STEP1["Schritt 1: $/axes/x/homing/allow_single_axis\nAchsenindex weiterschalten"]
    DONE["Alle Achsen fertig\n_homing_queries_sent = true\nHeap-Meilenstein protokolliert"]

    SR --> SHQ
    SHQ --> TICK
    TICK --> STEP0 --> STEP1 --> TICK
    STEP1 -->|letzte Achse| DONE
```

FluidNC-Builds, die keine Homing-Einstellungen pro Achse haben, antworten mit `error:3` / `[MSG:ERR: Invalid $ statement]`. Das Fenster `_ignore_invalid_statement_count` schluckt genau `axis_count * 2` solche Antworten (eine pro Befehl, zwei Befehle pro Achse), ohne sie als echte Fehler an die Weboberfläche weiterzuleiten.

Die von FluidNC gesendeten `[MSG:ERR: ...]`-Zeilen, wenn keine SD-Karte eingelegt ist, werden immer ignoriert (Teilübereinstimmung, daher wird jeder Fehlercode abgedeckt): `sdmmc_card_init failed code 0x...`, `Failed to mount device`, `filesystem error: SD Card is inaccessible: ESP_...`. Es handelt sich nicht um Firmware-Fehler, daher setzen sie weder `firmware_status` auf `ERROR:...` / `last_error_status` noch fügen sie einen Eintrag zum Nachrichtenverlauf hinzu. Die Liste ist `sd_absent_errors[]` im `[MSG:ERR:`-Zweig des FluidNC-Handlers.

---

## Klassifizierung eingehender Daten — `getType()`

`getType()` wird vom Gcode-Host bei jeder empfangenen Zeile **vor** `processCommand()` aufgerufen. Es gibt einen `ESP3DDataType`-Wert zurück, der die Freigabe von Flussoptions-Credits (ack → Freigabe eines Slots, der noch nicht bestätigt ist) und das Routing steuert.

| Antwortmuster | zurückgegebener `ESP3DDataType` |
|---|---|
| `<…>` (Statusmeldung) | `response` |
| `ok` (geankert) | `ack` |
| `error:N` | `error` |
| `ALARM:N` | `error` |
| `[MSG:…]`, `[GC:…]`, `[PRB:…]`, `[VER:…]`, `Grbl …` | `response` |
| `/SDCARD:…` | `response` |
| `[DIR:…]`, `[FILE:…]`, `[/sd/…]` oder `[/sd …]` | `response` |
| `G…`, `M…`, `T…` (mit numerischem Code) | `gcode` |
| `$…` | `esp_command` |
| `?`, `!`, `~`, `\x18` (einzelnes Zeichen) | `gcode` |
| `[ESPxxx]` | `esp_command` |
| `!` (Notfall-Gcode) | `emergency_command` |
| `[ESP701]` | `emergency_command` |
| `;`, `#`, `(` | `comment` |
| leere Zeile | `empty_line` |
| sonst | `unknown` |

> **Ack-Verankerung:** Nur eine Zeile, deren ersten zwei Bytes `ok` sind, gefolgt von Leerzeichen, Zeilenumbruch oder `\0`, gibt einen Flow-Control-Credit frei. Ein Übereinstimmen eines Teilstrings (z. B. ein Dateiname, der "ok" enthält) darf keinen Credit freigeben.

---

## Parsen des Statusberichts — `processStatus()`

`processCommand()` wird für jede Zeile aufgerufen, die nicht als Ack eingestuft wurde. Es gibt `true` zurück, wenn die Zeile erkannt und verarbeitet wurde.

```mermaid
flowchart TD
    DATA["Datenzeile empfangen"]
    OK{"beginnt mit 'ok'?"}
    STATUS{"isStatus() = '<...>'?"}
    GRBL{"beginnt mit 'Grbl ...[FluidNC'?"}
    ERROR{"beginnt mit 'error:'?"}
    ALARM{"beginnt mit 'ALARM:'?"}
    CFG{"beginnt mit '$' und enthält '='?"}
    GC{"beginnt mit '[GC:'?"}
    HOMED{"beginnt mit '[MSG:Homed'?"}
    MSGERR{"beginnt mit '[MSG:ERR:'?"}
    MSGMACHINE{"beginnt mit '[MSG:Machine:'?"}
    MSGINFO{"beginnt mit '[MSG:INFO:'?"}
    DIR{"beginnt mit '[DIR:', '[/sd/' oder '[/sd '?"}
    FILE{"beginnt mit '[FILE:'?"}
    PRB{"beginnt mit '[PRB:'?"}
    VER{"beginnt mit '[VER:'?"}
    SDCARD{"beginnt mit '/SDCARD:'?"}
    SCREEN["forwardToScreen() - M117"]
    UNKNOWN["return false"]

    CD{"$CD-Scan läuft?\nscanToolChangerLine()"}
    DATA --> CD -->|Zeile ausgeben| DONE0["return true"]
    CD -->|nein| OK
    OK -->|ja| DONE1["return true"]
    OK -->|nein| STATUS
    STATUS -->|ja| PROC_STATUS["processStatus()\n20+ ESP3DValues aktualisieren"]
    STATUS -->|nein| GRBL
    GRBL -->|ja| CONN["connection_status='C' setzen\nserver_status='C' setzen\nrequestControllerSessionReset()\nresetStartupCommandsSent()\nresetToolChangerScan()"]
    GRBL -->|nein| ERROR
    ERROR -->|ja| ERR_PROC["Fehlercode dekodieren\nfirmware_status, last_error_status setzen\naddMessageToHistory(ERR)"]
    ERROR -->|nein| ALARM
    ALARM -->|ja| ALM_PROC["Fehlercode dekodieren\nfirmware_status, last_error_status setzen\naddMessageToHistory(ERR)"]
    ALARM -->|nein| CFG
    CFG -->|ja| CFG_PROC["planner_blocks parsen\nhoming/cycle, allow_single_axis\nreport_inches -> report_unit"]
    CFG -->|nein| GC
    GC -->|ja| GC_PROC["parser_state setzen\nG20/G21 extrahieren -> current_unit"]
    GC -->|nein| HOMED
    HOMED -->|ja| HOMED_PROC["'?' in Echtzeit senden"]
    HOMED -->|nein| MSGERR
    MSGERR -->|ja| MSGERR_PROC["Ignore-Fenster prüfen\nfirmware_status, last_error_status setzen\naddMessageToHistory(ERR)"]
    MSGERR -->|nein| MSGMACHINE
    MSGMACHINE -->|ja| MACH_PROC["board_name setzen"]
    MSGMACHINE -->|nein| MSGINFO
    MSGINFO -->|ja| INFO_PROC["Maschinennamen extrahieren, falls vorhanden\nboard_name setzen\naddMessageToHistory(INFO)"]
    MSGINFO -->|nein| DIR
    DIR -->|ja| DIR_PROC["set_value_wait(firmware_file_entry)"]
    DIR -->|nein| FILE
    FILE -->|ja| FILE_PROC["nach zulässigen Endungen filtern\nfirmware_file_entry setzen, falls akzeptiert"]
    FILE -->|nein| PRB
    PRB -->|ja| PRB_PROC["probe_status setzen"]
    PRB -->|nein| VER
    VER -->|ja| VER_PROC["'FluidNC vX.Y.Z' extrahieren\nfw_version, target_fw_info setzen\nresetToolChangerScan()\nserver_status='C' (+ connection_status bei serieller Schnittstelle)"]
    VER -->|nein| SDCARD
    SDCARD -->|ja| SD_PROC["fw_has_sd='1' setzen"]
    SDCARD -->|nein| SCREEN
    SCREEN -->|überstimmt| SCR_PROC["status_bar_label setzen (M117)"]
    SCREEN -->|Kein Treffer| UNKNOWN
```

---

## Parsen des Statusberichts — `processStatus()`

Das Format des FluidNC-Statusberichts ist `<State|field:value|…>`. `processStatus()` zerlegt es und übergibt jedes decodierte Feld an `ESP3DValues`.

```mermaid
flowchart TD
    RAW["Rohdaten: <State|MPos:x,y,z|WCO:x,y,z|FS:f,s|Ov:f,r,s|Pn:XY|Bf:b,r|SD:p,file>"]
    S1["1. State -> firmware_status\nconnection_status / server_status -> 'C'"]
    S2["2. MPos: -> position_mx/my/mz/ma/mb/mc"]
    S3["3. WPos: -> position_wx/wy/wz/wa/wb/wc"]
    S4["4. WCO: -> wco_x/y/z/a/b/c (persistent)"]
    S5["5. Fehlende Positionen berechnen\nWPos = MPos - WCO  /  MPos = WPos + WCO"]
    S6["6. FS: -> feed_rate, spindle_speed\n(oder F: und S: getrennt)"]
    S7["7. Ov: -> feed_override, rapid_override, spindle_override"]
    S8["8. Pn: -> pin_states"]
    S9["9. A: -> accessory_states"]
    S10["10. Bf: -> buffer_blocks, buffer_bytes\n_stream_planner_blocks, _stream_rx_bytes werden aktualisiert"]
    S11["11. SD: -> job_progress, job_filename, job_status"]
    S12["12. Ln: -> job_current_line"]
    S13["13. axis_count -> sendHomingQueries() (einmalig)"]

    RAW --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8 --> S9 --> S10 --> S11 --> S12 --> S13
```

**Positionsgenauigkeit (a14):** Die Positionen behalten die Report-Genauigkeit der Firmware bei: 3 Nachkommastellen in mm, 4 in Zoll (`report_unit` = `1`). Dasselbe gilt für den WCO, da WPos daraus berechnet wird und ein gerundeter WCO WPos verschieben würde.

**Pins (a14):** `|Pn:` wird nur gemeldet, solange ein Pin aktiv ist. Fehlt das Feld, wird `pin_states` einmal geleert (nicht bei jedem Report), sodass die Weboberfläche veraltete Pins verwirft.

**Verfolgung von Reset before resume:** siehe [Reset Before Resume](#zurücksetzen-vor-dem-fortsetzen-a14) weiter unten.

**Persistenz des WCO:** FluidNC fügt `WCO:` nur in jedem n-ten Statusreport ein (die Report-Maske wird durch `$10=2` festgelegt). Fehlt er, lädt `processStatus()` die zuletzt gespeicherten WCO-Werte aus `ESP3DValues` und verwendet sie, um den fehlenden Positionstyp zu ermitteln. Das bedeutet, dass die Weboberfläche immer sowohl MPos als auch WPos besitzt, auch wenn nur einer davon in der Rohmeldung enthalten ist.

---

## `sendGcode()` — Einheitliche Befehlsweiterleitung

Alle ausgehenden Befehle (sowohl Realtime- als auch normale Befehle) laufen durch `sendGcode()`. Die Methode allokiert eine einzelne `ESP3DMessage`, setzt deren Priorität, hängt für normale Befehle einen Zeilenumbruch an (unter Verwendung eines festen 256-Byte-Stack-Puffers — keine Heap-Allokation) und gibt den Befehl an `esp3dCommands.dispatch()` weiter.

```mermaid
flowchart TD
    SG["sendGcode(data, origin, requestId, cmdType, priority)"]
    CHK_DATA{"Daten nicht leer?"}
    CHK_CLIENT{"canSendData()?"}
    NEW_MSG["ESP3DClient::newMsg(origin -> stream, admin)"]
    SET_PRI["newMsgPtr->priority = priority"]
    NEWLINE{"normales cmd\nZeilenumbruch fehlt?"}
    COPY_NL["in 256-Byte-Stackpuffer kopieren\nZeilenumbruch anhängen"]
    COPY_DIRECT["setDataContent direkt"]
    DISPATCH["esp3dCommands.dispatch(msg)"]

    SG --> CHK_DATA -->|ja| CHK_CLIENT
    CHK_DATA -->|nein| ERR["return false"]
    CHK_CLIENT -->|ja| NEW_MSG --> SET_PRI --> NEWLINE
    CHK_CLIENT -->|nein| ERR
    NEWLINE -->|ja| COPY_NL --> DISPATCH
    NEWLINE -->|nein| COPY_DIRECT --> DISPATCH
```

`sendGcode()` setzt `msg->realtime` ebenfalls anhand des Befehlstyps, den er kennt, sodass der G-code-Host ihn nicht erneut ermitteln muss. Das Realtime-Zeichen `?` ist ein einzelnes Byte ohne Zeilenumbruch: FluidNC sendet dafür kein `ok` und antwortet sofort, auch im Zustand Hold (der alte Hinweis, dass sich `ok` während eines Hold stapelt, gilt nicht mehr).

**Priorität vs. Befehlstyp:**

| `cmdType` | `priority` | Anwendungsfall |
|---|---|---|
| `realtime` | `normal` | `?` Statusabfrage — beachtet die Reihenfolge der Warteschlange |
| `realtime` | `high` | `!` Vorschub-Hold, `\x85` Jog-Abbruch — umgeht die Host-Warteschlange |
| `normal` | `normal` | Standard-G-code und `$`-Befehle (Standard) |
| `normal` | `high` | Zukünftige Verwendung (Host umgehen, normale Formatierung) |

---

## Zurücksetzen vor dem Fortsetzen (a14)

Eine abgebrochene Sequenz, die mit `!` angehalten wurde (zum Beispiel STOP während eines Probezyklus oder eines Werkzeugwechsels), darf niemals durch `~` neu gestartet werden. Die Ansicht ruft `requestResetBeforeResume()` auf (LVGL-Task), das einen atomaren Zustand aktiviert:

| Zustand | Festgelegt durch | Bedeutung |
|---|---|---|
| `none` | Standard; ein gesendeter Soft-Reset; die Steuerung hat Hold auf andere Weise verlassen | Nichts ausstehend |
| `armed` | `requestResetBeforeResume()` | Wartet auf den Status HOLD (RUN wird akzeptiert: Abbremsen direkt nach `!`) |
| `hold_seen` | `processStatus()` (RX-Task) | Die Steuerung ist angehalten |

Solange der Zustand nicht `none` ist, wird ein Zyklusstart `~`, der über `sendGcode()` gesendet wird, durch `gcodeHostService.resetAll()` und einen Soft-Reset `0x18` ersetzt (die Steuerung verwirft ihren Puffer, die gerade laufende Zeile würde also nie bestätigt). Jeder tatsächlich gesendete Soft-Reset löscht den Zustand; bei einem Übertragungsfehler bleibt er aktiviert. Jeder andere Status als HOLD (oder RUN vor dem Anhalten) löscht ihn, sodass ein veralteter Marker einen späteren Fortsetzen niemals in einen Reset verwandeln kann. Aufrufer: Ansicht für Probe und Werkzeugwechsel jeder CNC-Firmware.

## Werkzeugwechsler-Scan — `$CD` (a14)

`requestToolChangerScan()` (LVGL-Task) sendet `$CD` einmal pro Steuerungssitzung, um zu erfahren, ob eine Spindel einen Werkzeugwechsler hat. Das Ergebnis steht im Wert `fw_tool_changer`:

| Wert | Bedeutung |
|---|---|
| `?` | Unbekannt (noch kein Scan, Scan abgebrochen, neue Sitzung) |
| `s` | Scan ausstehend (die Werkzeugwechsel-Ansicht hält M6T bis zur Antwort deaktiviert; ein Dump dauert einige Sekunden) |
| `0` | Kein Werkzeugwechsler |
| `1` | Eine Spindel hat ein nicht leeres `atc:` oder `m6_macro:` |

Der Scan-Zustand (`idle` → `sent` → `dump_seen` → `idle`) ist atomar und wird von beiden Tasks geschrieben. Während er läuft, sieht `scanToolChangerLine()` zuerst jede Zeile: Konfigurations-Dump-Zeilen (`key:` / `key: value`, auf oberster Ebene oder eingerückt) werden verbraucht; das abschließende `ok` beendet den Scan erst, wenn der Dump begonnen hat (ein früheres `ok` gehört zu einem älteren Befehl); `error:` oder 10 s ohne Ende (`TOOL_CHANGER_SCAN_TIMEOUT_MS`) ergeben `?`, und die Ansicht greift dann auf die Erkennung des fehlenden Werkzeugwechslers nach M6T zurück. `resetToolChangerScan()` (Banner, `$I`-Antwort) setzt `?` erneut, da die Konfiguration sich geändert haben kann. UX-Ablauf: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Flow-Control-Schnittstelle

Das Modul [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) ruft bei jedem TX-Gate-Check die folgenden Methoden auf. Sie müssen gecachte Ganzzahlen zurückgeben — im Hot Path ist kein String-Parsing erlaubt.

| Methode | Gibt zurück | Aktualisiert durch |
|---|---|---|
| `getStreamMaxInFlight()` | `4` (Konstante zur Compile-Zeit) | — |
| `getStreamPlannerBlocksFree()` | `_stream_planner_blocks` (uint8_t) | `processStatus()` über das Feld `|Bf:|` |
| `getStreamRxBytesFree()` | `_stream_rx_bytes` (uint16_t) | `processStatus()` über das Feld `|Bf:|` |
| `getStreamRxBufferSize()` | `256` (maximale Zeilenlänge von FluidNC) | — |

`|Bf:b,r|` wird vor der Verschmälerung begrenzt: ein fehlerhafter Wert > 255 oder > 65535 wird auf das Maximum des Typs begrenzt statt zu überlaufen.

---

## Nachrichtenverlauf

Der Ringpuffer sammelt die von der Firmware empfangenen Zeilen `[MSG:ERR:]` und `[MSG:INFO:]`. Er wird von [firmware_status_screen](firmware_status.md) über `getMessageHistory()` verwendet.

```mermaid
sequenceDiagram
    participant RX as Gcode-Host-Task (RX-Pfad)
    participant H as esp3dGcodeHandler
    participant EV as ESP3DValues
    participant UI as firmware_status_screen (LVGL-Task)

    RX->>H: processCommand("[MSG:ERR:Homing fail]")
    H->>H: addMessageToHistory(ERR, "Homing fail")\n_message_history.push_back()\nRingpuffer: pop_front bei > 30
    H->>EV: set_value(message_history, "Homing fail")
    EV->>UI: Registrierungs-Callback (LVGL-Task)
    UI->>H: getMessageHistory() - gibt Snapshot-Kopie unter Mutex zurück
    UI->>UI: Nachrichtenliste neu rendern
```

**Threadsicherheit:** `_message_history` wird durch `_message_history_mutex` geschützt. `addMessageToHistory()` sperrt den Mutex für die Änderung am Deque und gibt ihn wieder frei, bevor `set_value()` aufgerufen wird (diese Funktion erwirbt den Mutex von `ESP3DValues`), um Deadlocks durch Sperrreihenfolge zu verhindern. `getMessageHistory()` gibt einen Snapshot als `std::vector` zurück — Aufrufer iterieren niemals über das aktive Deque.

**Zu wenig Speicher (a14):** Das Aufbauen der Nachrichtenzeichenkette und das Einfügen in das Deque sind in `try` / `catch (std::bad_alloc)` eingebettet. Bei OOM in der RX-Aufgabe wird die Nachricht verworfen und der bisherige Verlauf beibehalten, zusammen mit einem Fehlerprotokoll, das den freien Heap und den größten freien Block nennt, anstatt dass `abort()` das Board zurücksetzt.

---

## Tabellen für Fehler- und Alarmcodes

FluidNC meldet Fehler als `error:N` und Alarme als `ALARM:N`. `processCommand()` ordnet numerischen Codes kurze englische Texte über `fluidnc_error_text()` und `fluidnc_alarm_text()` zu (statische Funktionen auf Dateiebene, nicht exportiert).

**Fehlercodes (Auswahl):**

| Code | Text |
|---|---|
| 1 | Erwartetes Befehlszeichen |
| 8 | Befehl erfordert Ruhezustand |
| 9 | G-code lock |
| 60 | Gerät konnte nicht gemountet werden |
| 110 | Authentifizierung fehlgeschlagen |
| 130 | Jog abgebrochen |
| 152 | Konfiguration ist ungültig |

**Alarmcodes:**

| Code | Text |
|---|---|
| 1 | Hartlimit ausgelöst |
| 3 | Reset während der Bewegung |
| 4 | Tastabtastung fehlgeschlagen (Anfangszustand) |
| 6 | Referenzfahrt fehlgeschlagen (Reset) |
| 9 | Homing fehlgeschlagen (kein Endschalter) |
| 14 | Unhomed |

Vollständige Tabellen befinden sich in der `.cpp`-Datei. Nicht erkannte Codes fallen auf `"Unknown error"` / `"Unknown alarm"` zurück.

---

## Hilfsfunktionen für den Parser-Status (statisch)

Diese Hilfsfunktionen parsen den modalen Statusstring `[GC:]`, der nach `$G` empfangen wird. Es sind statische Methoden, die aus jeder Ansicht der FluidNC-Benutzeroberfläche verwendet werden können, ohne dass eine Handler-Instanz erforderlich ist.

### `parseMCodes(gc_state)`

Gibt eine `uint8_t`-Bitmaske der aktiven M-Codes zurück. Verwendung mit `is_mcode_set()`.

```cpp
const char* ps = esp3dXValues.get_value(ESP3DValuesIndex::parser_state);
uint8_t m = ESP3DGCodeHandlerService::parseMCodes(ps);
bool spindle_on = ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M3)
               || ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M4);
```

### `extractWCS(parser_state)`

Gibt einen Zeiger auf einen statischen 4-Byte-Puffer zurück (`"G54"` … `"G59"`, `"G28"`, `"G30"`, `"G92"`). Standard ist `"G54"`, falls nichts gefunden wird. Der letzte passende G-Code gewinnt (behält Sonderfälle ab, in denen der Parser-Status mehrere WCS-Codes auflistet).

### `extractValue(parser_state, prefix)`

Gibt einen Zeiger auf einen statischen 12-Byte-Puffer zurück, der den numerischen Wert enthält, der auf das angegebene Präfixzeichen folgt (`'F'` für Vorschubgeschwindigkeit, `'S'` für Spindeldrehzahl, `'T'` für Werkzeugnummer). Gibt `"0"` zurück, wenn nichts gefunden wird.

> **Warnung zum statischen Puffer:** Alle drei Hilfsfunktionen schreiben in einen einzigen `static char`-Puffer. Sie sind nicht wiederaufrufbar und dürfen nur aus dem LVGL-Task (Core 1) aufgerufen werden.

---

## `runMacroFile()`

FluidNC verfügt über eine in der Firmware integrierte SD-Karte. Makros, die darauf gespeichert sind, werden durch Senden von `$SD/Run=<absolute_path>` ausgeführt. Dies steht im Gegensatz zu grbl (keine Firmware-SD — Makros werden vom SD des Handbediengeräts über den gcode-Host gestreamt) und grblHAL (ähnliches Firmware-SD-Modell).

```cpp
bool ESP3DGCodeHandlerService::runMacroFile(const std::string& absolute_macro_path) {
    std::string command = "$SD/Run=" + absolute_macro_path;
    return sendGcode(command.c_str(), ESP3DClientType::system, {.id = 0},
                     ESP3DCommandType::normal);
}
```

Wird von [fluidnc_module_files](fluidnc_module_files.md) aufgerufen, wenn der Benutzer den Start eines Auftrags aus der Datei-Ansicht bestätigt.

---

## Ziel-Einstellungen (a14)

`main/target/cnc/fluidnc/esp3d_target_settings_defs.inc` hat diese NVS-Einstellungen erhalten (INI-Abschnitt `[pendant]`):

| Einstellung | NVS-Schlüssel | Standard | Rolle |
|---|---|---|---|
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | `0` | Die Einstellungsliste zeigt die Jog-Einstellungen aller 6 Achsen (`1`) oder nur der erkannten Achsen (`0`; 3, wenn noch nicht verbunden) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | `0` | `1`: Jog-Schritte/Vorschübe und ihre Beschriftungen folgen der Meldeeinheit (`$13` / `report_inches`) anstelle von G20/G21, und jedes `$J` trägt dieses Einheitswort (`$J=G21G91…` / `$J=G20G91…`). Die Sonde folgt derselben Einheit (Beschriftung "Commands in position unit"); ihr Einheitswort ist modal, daher werden Arbeitseinheit und Distanzmodus nach einer erfolgreichen Sondeierung wiederhergestellt. `0`: klassisch, kein Einheitswort bei linearen Achsen. Drehachsen erhalten immer `G21` |
| `esp3d_x/y/z_probe_params` | `tgt_prb_x/y/z` | `mm;0;30;5;300;in;0;1.2;0.2;12` (Z: `mm;10;-50;3;200;in;0.4;-2;0.12;8`) | Sonde pro Achse `offset;max_travel;retract;feed_rate`, ein Abschnitt pro Arbeitseinheit, bearbeitet nur über die Sonden-Ansicht |
| `esp3d_a/b/c_probe_params` | `tgt_prb_a/b/c` | `0;360;10;100` | Drehachsen: Grad, kein Einheitsabschnitt |
| `esp3d_jog_wheel_sensitivity` | `jog_wheel_sens` | `0` | Nur mit `ESP3D_HARDWARE_ENCODER_FEATURE`. `0` = klassisches Handrad-Jog; `1`–`100` = der Vorschub folgt der Radgeschwindigkeit, nächster Schritt oberhalb einer Geschwindigkeitsschwelle (siehe [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)) |

Die Jog-Schritt- und Vorschublisten haben jetzt einen Abschnitt pro Arbeitseinheit, zum Beispiel `mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4` und `mm;100;500;1000;2000;5000;in;4;20;40;80;200` (siehe [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)). Vollständige Einheitenlogik: [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

---

## `ESP3DValues`, die von diesem Modul geschrieben werden

`processStatus()` und `processCommand()` schreiben gemeinsam die folgenden Werte. Alle nachgelagerten UI-Ansichten registrieren sich dafür über `esp3dXValues.subscribe()`.

| `ESP3DValuesIndex` | Geschrieben bei | Quellfeld |
|---|---|---|
| `firmware_status` | Jeder Statusbericht | `<State>` |
| `connection_status` | Bei `<…>`, `Grbl …[FluidNC`-Banner oder `$I`-Antwort auf einer seriellen / UART-Ext-Verbindung | — |
| `server_status` | Bei `<…>`, `Grbl …[FluidNC`-Banner oder `$I`-Antwort | — |
| `report_unit` | `$/report_inches=`-Antwort | `0` mm, `1` inch |
| `fw_tool_changer` | `$CD`-Scan | `?`, `s`, `0`, `1` |
| `position_mx/my/mz/ma/mb/mc` | Statusbericht | `MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | Statusbericht | `WPos:` oder berechnet |
| `wco_x/y/z/a/b/c` | Statusbericht (wenn `WCO:` vorhanden) | `WCO:` |
| `axis_count` | Erster Statusbericht mit Positionen | abgeleitet |
| `feed_rate` | Statusbericht | `FS:` oder `F:` |
| `spindle_speed` | Statusbericht | `FS:` oder `S:` |
| `feed_override` | Statusbericht | `Ov:`-Feld 0 |
| `rapid_override` | Statusbericht | `Ov:`-Feld 1 |
| `spindle_override` | Statusbericht | `Ov:`-Feld 2 |
| `pin_states` | Statusbericht | `Pn:` |
| `accessory_states` | Statusbericht | `A:` |
| `buffer_blocks` | Statusbericht | `Bf:`-Feld 0 |
| `buffer_bytes` | Statusbericht | `Bf:`-Feld 1 |
| `job_progress` | Statusbericht | `SD:`-Prozentwert |
| `job_filename` | Statusbericht | `SD:`-Dateiname (entfernt das Präfix `/sd/`) |
| `job_status` | Statusbericht | aus dem SD-Fortschritt abgeleitet |
| `job_current_line` | Statusbericht | `Ln:` |
| `parser_state` | `[GC:]`-Antwort | vollständiger bereinigter String |
| `current_unit` | `[GC:]`-Antwort | G20=inch(`"1"`), G21=mm(`"0"`) |
| `probe_status` | `[PRB:]`-Antwort | `x,y,z:success` |
| `fw_version` | `[VER:]`-Antwort | `FluidNC vX.Y.Z` |
| `target_fw_info` | `[VER:]`-Antwort | wie `fw_version` |
| `fw_has_sd` | `/SDCARD:`-Antwort | `"1"` |
| `board_name` | `[MSG:Machine:]` / `[MSG:INFO:Machine …]` | Maschinenname als String |
| `last_error_status` | `error:N` / `ALARM:N` / `[MSG:ERR:]` | Fehlertext |
| `firmware_file_entry` | `[DIR:]`, `[FILE:]`, `[/sd/]` / `[/sd ]` (Endekennung: ältere FluidNC senden `[/sd/ Free:…]`, neuere Versionen `[/sd Free:…]`) | rohe Firmware-Zeile, mit `set_value_wait()` |
| `planner_blocks` | `$/planner_blocks=N`-Antwort | Wert-String |
| `homing_cycle_x/y/z/a/b/c` | `$/axes/x/homing/cycle`-Antwort | `"0"` / `"1"` |
| `homing_single_x/y/z/a/b/c` | `$/axes/x/homing/allow_single_axis` | `"0"` / `"1"` |
| `message_history` | `[MSG:ERR:]` / `[MSG:INFO:]` | nur als Auslöser für die Benachrichtigung |
| `status_bar_label` | `M117`-Befehl | Nachrichtentext |

## Gegenstück-Module

Die Handler-Schnittstelle ist für alle drei CNC-Ziele identisch. Firmware-spezifische Unterschiede sind in der jeweiligen `esp3d_gcode_handler_service.cpp` gekapselt.

| Modul | Verzeichnis | Firmware | SD-Modell |
|---|---|---|---|
| `cnc_fluidnc` *(dieses Modul)* | `main/target/cnc/fluidnc/` | FluidNC | Firmware-SD — `$SD/Run=` |
| `cnc_grbl` | `main/target/cnc/grbl/` | grbl | Kein Firmware-SD — Stream vom CNC-Handbediengerät |
| `cnc_grblhal` | `main/target/cnc/grblhal/` | grblHAL | Firmware-SD — Firmware-Run-Befehl |

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|---|---|
| [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Ruft `getType()`, `processCommand()`, `hasAck()`, `sendStartupCommands()` und die Flow-Control-Getter auf |
| [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Liest `_stream_planner_blocks` / `_stream_rx_bytes` für die TX-Steuerung |
| [ESP3DValues](values.md) | System observabler Werte — empfängt den gesamten geparsten Firmware-Status |
| [ESP3DCommands](esp3d_core.md) | `canSendData()`-Absicherung; `dispatch()` für ausgehende Nachrichten |
| [ESP3DSettings](esp3d_core.md) | Liest `esp3d_polling_interval` und `esp3d_files_extensions` aus NVS |
| [fluidnc_module_files](fluidnc_module_files.md) | Ruft `runMacroFile()` für den Start eines SD-Jobs auf |
| [firmware_status_screen](firmware_status.md) | Verwendet `getMessageHistory()` |
| [fluidnc_module screens](fluidnc_module.md) | Registriert sich für die von diesem Modul geschriebenen Werte |

---

## Wichtige Einschränkungen

- **Mutationen nur im Host-Task.** `_startup_commands_phase`, `_homing_query_*` und `applyStartupReset()` werden ausschließlich im gcode-Host-Task geschrieben. `resetStartupCommandsSent()` ist die einzige Methode, die sicher aus anderen Tasks aufgerufen werden kann (sie erhöht nur einen `std::atomic`).
- **Kein Blockieren in `handle()`.** `sendStartupCommands()` und `tickHomingQueries()` senden einen Befehl pro Aufruf und kehren sofort zurück — sie rotieren nie und warten nicht auf eine Antwort.
- **Keine Heap-Allokation im Hot-Pfad von `sendGcode()`.** Der Puffer zum Anhängen des Zeilenumbruchs ist ein 256-Byte-Array auf dem Stack. Befehle, die länger als 254 Bytes sind, werden mit einem Fehlerprotokoll abgelehnt.
- **`_stream_planner_blocks` / `_stream_rx_bytes` sind nur Cache.** Sie werden aus `|Bf:|` in `processStatus()` aktualisiert und in `gcodeHostFlowCanSendLine()` ohne String-Parsing gelesen.
- **Der Mutex des Nachrichtenverlaufs darf bei `set_value()` nicht gehalten werden.** `addMessageToHistory()` gibt `_message_history_mutex` immer frei, bevor `ESP3DValues` benachrichtigt wird, um einen Deadlock durch unterschiedliche Sperrreihenfolge mit dem internen Mutex von `ESP3DValues` zu vermeiden.
- **Statische Parser-Puffer sind nicht reentrant.** `extractWCS()`, `extractValue()` und `parseMCodes()` schreiben in `static char`-Puffer. Sie dürfen nur aus dem LVGL-Task (Core 1) oder aus einem Kontext mit nur einem Thread aufgerufen werden.


## Design-Dokumente (Repository)

- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
