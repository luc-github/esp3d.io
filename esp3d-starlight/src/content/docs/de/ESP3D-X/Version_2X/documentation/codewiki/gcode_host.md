---
title: "GCode-Host-Modul"
---

# GCode-Host-Modul

Das Modul `gcode_host` ist der **zentrale CNC-Befehlsplaner** der Firmware des CNC-Handbediengeräts. Jeder ausgehende G-Code- oder ESP-Befehl — ob interaktiv eingegeben, durch ein Makro ausgelöst oder aus einer Datei gestreamt — wird über dieses Modul gereiht, getaktet und bestätigt. Es erzwingt die Flusskontrolle, serialisiert gleichzeitige Befehlsquellen und verwaltet den vollständigen Lebenszyklus der Streaming-Aufträge.

---

## Verwandte Dokumentation

| Dokument | Thema |
|----------|-------|
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Aufteilung von Core- und Domänenfluss, CMake-Einbindung, Testumfang |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Details zur Zustandsmaschine, Semantik von Pause/Fortsetzen/Abbruch, Fluss-Gates |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Nachrichten-Routing: normal vs. hohe Priorität |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Transport-Lebenszyklus, Verbindungsstatus |
| [`Core_Platform_&_Infrastructure.md`](Core_Platform_and_Infrastructure.md) | Basisklasse ESP3DClient, Nachrichtensystem |

---

## 1. Zweck und Position des Moduls

Das Modul `gcode_host` liegt zwischen allen Befehlserzeugern (UI-Ansichten, Makros, HTTP-/WebSocket-Handler, dem Befehlssubsystem) und dem einzelnen aktiven Ausgabetransport (seriell, USB-seriell, Bluetooth SPP/BLE, Socket oder WebSocket). Es ist der **alleinige Eigentümer des ausgehenden CNC-Kanals**.

```mermaid
graph TB
    subgraph Producers
        UI[UI-Ansichten<br/>Jog / Status / Makros]
        CMD[ESP3DCommands<br/>ESP700 / ESP701]
        HTTP[HTTP / WebSocket<br/>Handler]
        MACRO[Makro-Manager<br/>SD- / Flash-Skripte]
    end

    GH["ESP3DGCodeHostService<br/>(gcode_host)"]

    subgraph Transports["Ausgabe-Transporte - einer aktiv"]
        SER[Serielle UART]
        USB[USB-seriell]
        BT[BT SPP / BLE]
        SOCK[Socket / WebSocket]
    end

    CNC["CNC-Firmware<br/>FluidNC / grblHAL / GRBL"]

    Producers -->|"process(msg)"| GH
    GH -->|"an _outputClient weiterleiten"| Transports
    Transports <-->|Bytes| CNC
    CNC -->|"ok / error / status"| Transports
    Transports -->|RX-Nachrichten| GH
```

---

## 2. Architektur auf hoher Ebene

Das Modul ist in einen **zielunabhängigen Kern** und eine **Flow-Implementierung pro Firmware-Familie** aufgeteilt. Die Aufteilung wird zur Compile-Zeit durch CMake festgelegt — es gibt keine Polymorphie zur Laufzeit.

```mermaid
graph LR
    subgraph Core["Kern - main/modules/gcode_host/"]
        HSvc["ESP3DGCodeHostService<br/>Warteschlangen · Zustandsautomat · Datei-E/A<br/>Timeout · Purge · ESP700 API"]
        XStr["ESP3DXStream<br/>Transport-Orchestrator"]
    end

    subgraph Flow["Ablauf - main/target/family/modules/gcode_host/"]
        CNC_F["CNC-Ablauf - target/cnc/<br/>OK-Gutschrift + Planner-/RX-Gates"]
        NONE_F["None-Ablauf - target/none/<br/>Permissiver Passthrough"]
        FUT_F["3D-Ablauf - target/3dprinter/ ⬜<br/>Stub bis Marlin"]
    end

    subgraph Handler["Handler - main/target/firmware/"]
        FNC[FluidNC-Handler]
        GBH[grblHAL-Handler]
        GBL[GRBL-Handler]
    end

    HSvc -->|"gcodeHostFlow*()"| Flow
    XStr --> HSvc
    HSvc -->|"esp3dGcodeHandler.*"| Handler
```

**Zuständigkeiten der Schichten:**

| Schicht | Pfad | Rolle |
|-------|------|------|
| **Kern** | `main/modules/gcode_host/` | Warteschlangen, FreeRTOS-Task, Datei-I/O, Zustandsmaschine, `_forwardUrgent`, ESP700/701-API |
| **CNC-Flow** | `main/target/cnc/modules/gcode_host/` | `ok`-Credit + Planner-Puffer-/RX-Fenster-Gates — heute aktiv |
| **None-Flow** | `main/target/none/modules/gcode_host/` | Permissive Weiterleitung für `TARGET_FW_NONE` |
| **3D-Flow ⬜** | `main/target/3dprinter/modules/gcode_host/` | Stub, bis das Marlin-Streaming mit Prüfsummen implementiert ist |
| **Handler** | `main/target/cnc/<fw>/` | Statusmeldungen parsen, Puffer-Caches verwalten, `hasAck()`, `isRealTimeCommand()` |

---

## 3. Karte der Quelldateien

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h      ← ESP3DGCodeHostService, ESP3DGcodeStream, ESP3DPurgeCommand
├── esp3d_gcode_host_service.cpp    ← Main service implementation + FreeRTOS task
├── esp3d_gcode_host_types.h        ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h                ← ESP3DXStream declaration
└── esp3d_x_stream.cpp              ← Transport orchestrator + streamTask

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← CNC flow gate logic (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← Permissive stub (TARGET_FW_NONE)

main/target/cnc/<firmware>/
├── esp3d_gcode_handler_service.h   ← Handler interface
└── esp3d_gcode_handler_service.cpp ← Status parsing, buffer cache, firmware-specific logic
```

---

## 4. Kern-Datenstrukturen

### `ESP3DGcodeStream`

Jedes Element in der Warteschlange — ob ein einzelner Befehl, ein Stapel mit mehreren Befehlen oder ein Dateipfad — ist ein im Heap allozierter `ESP3DGcodeStream`-Knoten:

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `id` | `uint64_t` | Zeitstempel der Erstellung in ms — wird auch als Basis für die Auftragsdauer verwendet |
| `requestId` | `uint` | Herkunfts-Tag für `purgeByRequestId()` (0 = ohne Tag, wird nie gelöscht) |
| `totalSize` | `uint64_t` | Byte-Länge des Payload-Strings oder Dateigröße |
| `processedSize` | `uint64_t` | Bestätigt verarbeitete Bytes (wird für die Fortschrittsmeldung verwendet) |
| `cursorPos` | `uint64_t` | Aktuelle Leseposition im Payload oder in der Datei |
| `type` | `ESP3DGcodeHostStreamType` | Stream-Klassifizierung (siehe Tabelle unten) |
| `state` | `ESP3DGcodeStreamState` | Aktueller Zustand der Zustandsmaschine |
| `auth_type` | `ESP3DAuthenticationLevel` | Authentifizierungskontext, der von der Quelle mitgenommen wird |
| `active` | `bool` | Wird durch die Stream-Auswahl gesetzt; inaktive Streams werden ohne Verarbeitung festgehalten |
| `dataStream` | `char*` | Im Heap allozierter Payload-String oder Dateisystempfad |
| `realtime` | `bool` | Realtime-Befehlsbyte (aus `ESP3DMessage::realtime`): wird ungeschützt gesendet, ohne `\n`, ohne Flow-Credit, ohne Warten auf eine Bestätigung (a14) |
| `origin` | `ESP3DClientType` | Ursprünglicher Client eines Befehls-Streams (`no_client` für Dateien und interne Skripte): ermöglicht es, bei einem Überlauf eines lokalen Puffers nur diese Quelle zu bereinigen (a14) |

`_addStream()` / `_addStreams()` nehmen den `realtime`-Schalter und den `origin` entgegen. Ein Allokationsfehler (Heap erschöpft, zum Beispiel bei einem Strom von Benutzereingaben) verwirft den Befehl mit einem Eintrag im Fehlerprotokoll; wird er nicht abgefangen, führte die Exception früher zu einem `abort()` des Host-Tasks.

### `ESP3DPurgeCommand`

Wird in der sequenziellen Purge-Überladung für geordnete Befehle nach dem Bereinigen mit Verzögerungen zwischen den Befehlen verwendet:

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `cmd` | `const char*` | Befehls-String, der nach dem Bereinigen mit hoher Priorität gesendet wird |
| `delay_ms` | `uint32_t` | Verzögerung nach dem Senden dieses Befehls (0 = keine) |

### Stream-Typen (`ESP3DGcodeHostStreamType`)

| Typ | Quelle | Warteschlange | Beschreibung |
|------|--------|-------|-------------|
| `single_command` | UI / API | `_scripts` | Ein G-code- oder ESP-Befehl |
| `multiple_commands` | API | `_scripts` | Durch Zeilenumbruch/Semikolon getrennte Befehlssammlung |
| `fs_script` | Makro | `_scripts` | Datei im Flash-Dateisystem, sofort ausgeführt (Priorität) |
| `sd_script` | Makro | `_scripts` | Datei auf der SD-Karte, sofort ausgeführt (Priorität) |
| `fs_stream` | ESP700 | `_streams` | Flash-Datei-Auftrag, zeilenweise gestreamt |
| `sd_stream` | ESP700 | `_streams` | SD-Karten-Auftrag, zeilenweise gestreamt |

Die Unterscheidung zwischen `*_script` und `*_stream` wird in `_add_stream()` durch den Schalter `executeFirst` festgelegt: Skripte reihen sich in die Prioritäts-Warteschlange `_scripts` ein; Streams reihen sich in die Warteschlange `_streams` (Hauptauftrag) ein.

---

## 5. Duales Warteschlangensystem

Der Dienst verwaltet zwei unabhängige Listen, die jeweils durch ihre eigene Mutex geschützt sind:

```mermaid
graph TB
    subgraph Scripts["_scripts  -  sofortige / Prioritäts-Warteschlange"]
        S1[single_command]
        S2[multiple_commands]
        S3[fs_script]
        S4[sd_script]
    end

    subgraph Streams["_streams  -  Warteschlange für langlaufende Datei-Jobs"]
        M1["fs_stream - Job 1"]
        M2["fs_stream - Job 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Aktiver Stream<br/>_current_stream_ptr"]

    Scripts -->|"hat Vorrang"| SEL
    Streams -->|"Fallback, wenn _scripts leer ist"| SEL
    SEL --> ACT
```

**Auswahlregeln (bei jedem `handle()`-Tick ausgewertet):**

1. Wenn `_scripts` nicht leer ist, wird der erste Eintrag zum aktiven Stream.
2. Wenn `_scripts` leer ist und `_streams` einen Eintrag enthält, wird dieser aktiv.
3. Nur Datei-Streams (`fs_stream`, `sd_stream`) können von einem eingehenden Skript **verdrängt** werden; Befehls-Streams laufen ohne Unterbrechung bis zum Ende.
4. Ein Datei-Stream kann nur im Zustand `ready_to_read_cursor` oder `paused` verdrängt werden.
5. Wenn alle Skripte abgearbeitet sind und ein angehaltener Haupt-Stream `_resume_pending` gesetzt hat, löst die Stream-Auswahl den Neustart des Auftrags (Zustand `start`) automatisch aus.

Maximale Warteschlangentiefe: **50 Einträge** (`ESP3D_MAX_STREAM_SIZE`), jeweils unabhängig pro Warteschlange; überschüssige Ergänzungen werden verworfen und mit einem ratenbegrenzten Fehlerlog gemeldet (höchstens einmal pro 2 s).

---

## 6. Zustandsautomat der Streams

Jeder `ESP3DGcodeStream` durchläuft die folgenden Zustände, gesteuert durch `_handle_stream_states()`, maximal **4 Schritte pro `handle()`-Tick** (konfigurierbar über `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE`):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start : Stream in die Warteschlange eingereiht

    start --> ready_to_read_cursor : Datei geöffnet / Befehl bereit
    start --> error : Öffnen fehlgeschlagen

    ready_to_read_cursor --> read_cursor : Keine ausstehende Anfrage
    ready_to_read_cursor --> pause  : Pause angefordert (nur Haupt-Stream)
    ready_to_read_cursor --> abort  : Abbruch angefordert (nur Haupt-Stream)

    read_cursor --> send_gcode_command : G-code-Zeile gelesen
    read_cursor --> send_esp_command   : ESP-Befehl erkannt
    read_cursor --> end                : Cursor == totalSize
    read_cursor --> error              : Lesefehler

    send_gcode_command --> wait_for_ack         : Ack erforderlich UND Höchstzahl laufender Befehle erreicht
    send_gcode_command --> ready_to_read_cursor : Ack nicht erforderlich ODER Credits verfügbar
    send_gcode_command --> ready_to_read_cursor : Flow-Gate geschlossen - yield + Zeile speichern
    send_gcode_command --> error                : keine Verbindung / Allokationsfehler

    wait_for_ack --> ready_to_read_cursor : ok empfangen und Danksagungen verfügbar
    wait_for_ack --> error                : Timeout 10 s

    send_esp_command --> ready_to_read_cursor : Weiterlesen
    send_esp_command --> end                  : single_command abgeschlossen
    send_esp_command --> error                : Allokationsfehler

    pause --> paused : Pause-Skript in die Warteschlange eingereiht oder übersprungen
    paused --> resume : Fortsetzungsbenachrichtigung empfangen

    resume --> paused : Fortsetzungs-Skript in die Warteschlange eingereiht, _resume_pending gesetzt

    abort --> end : Stopp-Skript in die Warteschlange eingereiht oder übersprungen

    error --> end : Bereinigung und Benutzerbenachrichtigung

    end --> [*] : Stream-Knoten freigegeben
```

**Blockierende Zustände** — der Zustandsautomat ketten keine weiteren Schritte im selben Tick an, wenn er in einem dieser Zustände landet:
`wait_for_ack`, `paused`, `pause`, `error`, `end`, `abort`

---

## 7. Laufzeitschleife (`handle()`)

`handle()` wird alle `ESP3D_GCODE_HOST_TASK_TICK_MS` Millisekunden (Standard **10 ms**) vom dedizierten FreeRTOS-Task (`esp3d_gcode_host_task`, Kern 0, Priorität 14) aufgerufen:

```mermaid
sequenceDiagram
    participant Task as gcode_host_task
    participant H  as handle()
    participant N  as _handle_notifications()
    participant S  as _handle_stream_selection()
    participant M  as _handle_msgs() - RX-Warteschlange
    participant ST as _handle_stream_states() - maximal 4 Schritte
    participant GH as esp3dGcodeHandler.handle()

    loop alle 10 ms
        Task ->> H  : Aufruf
        H  ->> N  : FreeRTOS-Notifikationen für Pause/Fortsetzen/Abbruch prüfen (Indizes 1 / 2 / 3)
        H  ->> S  : aktiven Stream auswählen (Skripte vor Streams)
        H  ->> M  : RX-Warteschlange abarbeiten - ok / Fehler / Status aus der Firmware
        H  ->> ST : State-Machine weiterschalten (max. 4 Schritte, Stopp bei blockierendem Zustand)
        H  ->> GH : Tick des Firmware-Handlers
    end
```

**a14:** `handle()` ruft zuerst `consumeControllerSessionReset()` auf (siehe §11b). Die Tick-Dauer pro Phase wird auf Debug-Ebene protokolliert (temporäre Instrumentarisierung, 2026-11-01).

> **Warum RX vor den Zuständen?** Ein in `_handle_msgs()` empfangenes `ok` gibt `wait_for_ack` frei, damit die Kette `ready → read → send` im **selben Tick** abgeschlossen werden kann — entscheidend für den Durchsatz des GRBL-Einzelzeilen-Streamings über seriell/USB/BT.

---

## 8. CNC-Flusssteuerung

Die CNC-Flussimplementierung (`target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp`) schickt jede G-code-Zeile durch vier parallele Prüfungen, bevor die Übertragung freigegeben wird:

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"Planner-Blöcke > Schwellwert?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ Bf-Bytes-Snapshot?"}
    OK["✅ Senden möglich"]
    BLOCK["🚫 an ready_to_read_cursor abgeben<br/>(Zeile speichern - Skripte können ausgeführt werden, um Bf zu aktualisieren)"]

    SEND --> C1
    C1 -- Nein  --> BLOCK
    C1 -- Ja --> C2
    C2 -- Nein  --> BLOCK
    C2 -- Ja --> C3
    C3 -- Nein  --> BLOCK
    C3 -- Ja --> C4
    C4 -- Nein  --> BLOCK
    C4 -- Ja --> OK
```

| Gate | Mechanismus | Schwellenwert |
|------|-----------|-----------|
| **ok-Gutschrift** | `pending_ok`-Zähler (gesendete Zeilen abzüglich empfangener ok) | `getStreamMaxInFlight()` — 4 bei FluidNC / grblHAL |
| **Planerpuffer** | `|Bf:blocks|` aus dem Cache des Statusberichts | ≤ 5 Blöcke → blockiert |
| **RX-Fenster (hart)** | Lokaler Ring der Längen der in-flight Wire-Bytes; beim Senden gepusht, bei ok oder Fehler gepoppt | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B |
| **RX-Bytes-Snapshot** | Letzter `|Bf:bytes|`-Wert aus dem Statusbericht | Die Zeile muss passen; Gate inaktiv, bis der erste Bericht empfangen wurde |

### Flow-API (eine pro Build kompilierte Implementierung)

| Funktion | Wird aufgerufen, wenn |
|----------|-------------|
| `gcodeHostFlowReset()` | Streamstart, Abbruch, clear-all, Fehler |
| `gcodeHostFlowCanSendLine(len)` | Vor dem TX im Zustand `send_gcode_command` |
| `gcodeHostFlowOnLineSent(cmd)` | Nach erfolgreichem Dispatch — erhöht `pending_ok`, pusht in den RX-Ring |
| `gcodeHostFlowOnAck()` | Bei RX `ok` — verringert `pending_ok`, poppt aus dem RX-Ring |
| `gcodeHostFlowOnNack()` | Bei RX `error:N` — verringert `pending_ok`, poppt aus dem RX-Ring |
| `gcodeHostFlowAtInFlightCap()` | Nach dem Senden — entscheidet, ob `wait_for_ack` betreten wird |
| `gcodeHostFlowPendingOk()` | Abfrage der aktuellen Anzahl in-flight Gutschriften |

### Flow-Gate-Yield (Verhinderung von Livelock)

Wenn das Gate eine Zeile in `send_gcode_command` ablehnt, **parkt** der Stream dort nicht — dieser Zustand ist nicht unterbrechbar, daher würden die in der Warteschlange stehenden Skripte (der GRBL-`?`-Statuspoller, der `|Bf:|` aktualisiert) nie laufen und die Planer-Anzeige würde das Gate nie wieder öffnen. Stattdessen:

1. Die bereits gelesene Zeile wird gespeichert: `_flow_pending_line`, `_flow_pending_stream`, `_flow_pending_cursor`.
2. Der Stream gibt die Kontrolle an `ready_to_read_cursor` zurück (unterbrechbar — Skripte können laufen).
3. Bei erneutem Betreten von `read_cursor` wird die gespeicherte Zeile wiederhergestellt und der Stream springt direkt zurück nach `send_gcode_command`, ohne aus der Datei neu zu lesen.
4. Bei Pause/Abbruch, während eine Zeile aussteht, wird `cursorPos` auf `_flow_pending_cursor` zurückgesetzt, damit Fortsetzen die Zeile korrekt erneut liest (konsistent mit `_openFile` / `fseek` beim Fortsetzen).

### Keepalive / Link-Watchdog

Sowohl `wait_for_ack` als auch die Zustände mit geschlossenem Flow-Gate teilen dieselbe Watchdog-Regel, unabhängig vom vom Benutzer eingestellten Abfrageintervall:

- Nach **`ESP3D_WAIT_ACK_KEEPALIVE_MS`** (2 s) Stille: Ein Realtime-`?` wird mit **hoher Priorität** gesendet (keine Flow-Gutschrift verbraucht) — ein lebender Controller antwortet immer auf `?`, auch in Hold oder dwell.
- Nach **`ESP3D_COMMAND_TIMEOUT`** (10 s) vollständiger Stille: Flow-Reset, Stream in den Zustand `error` (`time_out`), `communication_lost` wird in der Statusleiste angezeigt.
- **Statusberichte setzen den Timeout zurück (a14).** CNC-`<…>`-Berichte sind vom Typ `response`, nicht `status`; sie werden jetzt erkannt (derselbe Test wie `isStatus()` der Handler) und setzen den Timeout zurück, sonst endete ein Befehl, der sein `ok` länger als 10 s zurückhielt (`$H` Homing, langes `G4`, Feed Hold), weiterhin in `time_out`, obwohl das Keepalive-`?` beantwortet wurde.

---

## 9. Priorität und Bypass für dringende Nachrichten

Der Service leitet Nachrichten anhand von `ESP3DMessagePriority` sofort innerhalb von `process()` weiter:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)<br/>Umleitung auf _outputClient<br/>Einreihen an den TX-Anfang<br/>(kein Flow, kein Warten auf Ack)"]
    QUEUE["addRxData(msg)<br/>Normale RX-Warteschlange<br/>Stream-Zustandsmaschine + Flow-Control"]

    MSG --> CHK
    CHK -- Ja --> URG
    CHK -- Nein  --> QUEUE
```

**Nachrichten mit hoher Priorität (dringend) umgehen vollständig:**
- Die RX-Warteschlange und die Zustandsmaschine des Streams
- Alle Gates der CNC-Flusssteuerung
- Das Warten auf ACK und die Timeout-Verfolgung

Typische Befehle mit hoher Dringlichkeit: Feed-Hold `!`, Zyklusstart `~`, Soft-Reset `0x18`, Jog-Abbruch `0x85`, Probe-/E-Stop-Flows, das Keepalive `?`, das vom Watchdog injiziert wird, und Abbruchbefehle nach dem Purge, die von `_sendHighPriorityCommand()` injiziert werden.

Siehe [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) für die vollständige Referenz zum Prioritäts-Routing.

---

## 10. Pause / Fortsetzen / Abbruch

Pause, Fortsetzen und Abbruch werden über FreeRTOS-Task-Benachrichtigungen auf dedizierten Indizes signalisiert (Pause=1, Fortsetzen=2, Abbruch=3; Index 0 ist das allgemeine Wecksignal). Sie zielen nur auf den **Hauptstream** (`_current_main_stream_ptr`) — nicht auf beliebige Skripte.

```mermaid
sequenceDiagram
    participant UI      as UI-Thread
    participant Host    as gcode_host_task
    participant Scripts as Warteschlange _scripts
    participant Job     as fs_stream-Job

    UI   ->> Host    : pause() - xTaskNotifyGiveIndexed(1)
    Note over Host   : Wird in ready_to_read_cursor angewendet<br/>nur, wenn current == main stream gilt.<br/>Das Skript (z. B. ?-Poller) läuft zuerst vollständig durch.
    Host ->> Job     : state = paused
    opt _pause_script konfiguriert
        Host ->> Scripts : _add_stream(pause_script)
        Scripts -->> Host: Skript läuft vollständig durch
    end

    UI   ->> Host    : resume() - xTaskNotifyGiveIndexed(2)
    Host ->> Job     : state = resume → zurück zu paused, _resume_pending = true
    opt _resume_script konfiguriert
        Host ->> Scripts : _add_stream(resume_script)
    end
    Note over Host   : _handle_stream_selection erkennt<br/>_scripts leer + _resume_pending<br/>→ löst Start aus (Datei erneut öffnen + fseek)
    Host ->> Job     : state = start → ready_to_read_cursor

    UI   ->> Host    : abort() - xTaskNotifyGiveIndexed(3)
    Host ->> Job     : state = abort → end
    opt _stop_script konfiguriert
        Host ->> Scripts : _add_stream(stop_script)
    end
```

**Wichtige Invarianten:**

| Regel | Grund |
|------|--------|
| Ausstehendes Pause/Abbruch wird verschoben, solange ein **Skript** aktiv ist | Verhindert, dass ein `?`-Polling-Skript im Zustand `pause` festhängt (`_pause_script` wird bei jedem Tick erneut injiziert) |
| `_resume_pending` verschiebt den Neustart des Jobs, bis `_scripts` leer ist | Verhindert, dass Jobzeilen vor dem Resume-Skript gesendet werden (z. B. Bewegung vor dem Neustart der Spindel) |
| Veraltete Anfragen werden verworfen, wenn der Hauptstream endet | Darf beim nächsten Job nicht ausgelöst werden |
| Zweites Resume während `_resume_pending` wird ignoriert | Keine doppelte Skript-Injektion |
| Pause bei bereits pausiertem Zustand wird ignoriert | Kein erneutes Einreihen von Pause-Skripten |
| Pause während des Resume-Skripts bricht `_resume_pending` ab | Der Job bleibt pausiert, statt hin und her zu springen |
| `abortAll()` verwirft alle in der Warteschlange stehenden `_streams`-Einträge hinter dem aktuellen Job | Die Skripte bleiben erhalten (das Stop-Skript muss weiterhin ausgeführt werden) |

---

## 11. Purge-API

Die Purge-Funktionen leeren atomar die in der Warteschlange stehenden Befehle und injizieren anschließend optional einen Befehl mit hoher Priorität. Sie sperren den Host-Task mit `_emergency_stopping` + `_waitHandleIdle(timeout)` (50 ms für die Purges, 500 ms für `resetAll()`), bevor sie die Warteschlangen verändern. Bei Zeitüberschreitung wird der Purge **abgelehnt**, niemals erzwungen: Die Listen bleiben unverändert, und nur der Befehl nach dem Purge wird gesendet. Siehe [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "Purges from another task":

```mermaid
sequenceDiagram
    participant Caller as Aufrufer - z. B. jog_screen
    participant Flag   as _emergency_stopping
    participant Host   as handle()-Tick
    participant Q      as RX / TX / _scripts-Warteschlangen

    Caller ->> Flag   : _emergency_stopping = true
    Caller ->> Host   : _waitHandleIdle(timeout) - wartet auf das Ende des laufenden Ticks (false = Purge abgelehnt)
    Caller ->> Q      : purgeRxByOrigin / purgeRxByRequestId
    Caller ->> Q      : purgeTxByOrigin / purgeTxByRequestId
    Caller ->> Q      : passende _scripts-Einträge löschen<br/>_current_stream_ptr vor free leeren (kein hängender Zeiger)
    opt commandAfterPurge gesetzt
        Caller ->> Host : _sendHighPriorityCommand(cmd)
    end
    Caller ->> Flag   : _emergency_stopping = false
```

### Verfügbare Purge-Methoden

| Methode | Filter | Typischer Anwendungsfall |
|--------|--------|-----------------|
| `purgeByOrigin(origin, cmd?)` | `ESP3DClientType`-Ursprung | Bricht alle Befehle aus einer bestimmten Eingabequelle ab |
| `purgeByRequestId(id, cmd?)` | `uint requestId` | Bricht Befehle ab, die mit einer bekannten ID versehen sind (z. B. alle Jog-Bewegungen) |
| `purgeByRequestId(id, cmds[], n)` | `uint requestId` + sequenzierte Befehle nach dem Purge | Sanfter Jog-Stopp mit progressiver Verzögerung und Pausen zwischen den Befehlen |

> Die Request-ID `0` ist **unmarkiert** und wird von `purgeByRequestId` niemals erfasst. Das Feld `stream->id` ist ein Erstellungszeitstempel — es ist keine Request-ID und darf nicht als solche verglichen werden.

---

### 11b. Reset, Overflow und Session-API (a14)

| Methode | Thread | Rolle |
|--------|--------|------|
| `resetAll()` | beliebig (UI) | Verwirft alles, was der Host hält: in der Warteschlange stehende Befehle und Jobs (einschließlich des aktuellen), den Flow-Control-Zustand, die RX-Warteschlange; löscht das Latch des Eingabeüberlaufs. Wird bei einem Soft-Reset des Controllers aufgerufen (Restart, Recover, Reset vor dem Fortsetzen): Der Controller verwirft seinen Puffer, daher käme für die laufende Zeile nie ein `ok`. Verwendet `_waitHandleIdle(500)`; wird bei Timeout abgelehnt (der Soft-Reset erreicht den Controller trotzdem, und dessen Banner verwirft den Host-Zustand im Host-Task) |
| `inputOverflowLatched()` | beliebig | `esp3d_rx_input_closed()`: wird durch einen Eingabeüberlauf gesetzt, nur von `resetAll()` gelöscht; die Statusanzeigen zeigen einen Fehler, solange es gesetzt ist |
| `requestControllerSessionReset()` | Ziel-RX-Task | Das Willkommens-Banner ist eingetroffen (Soft-Reset aus beliebiger Quelle oder Neustart des Controllers): setzt ein atomares Flag |
| `consumeControllerSessionReset()` | Host-Task | Wendet einen ausstehenden Session-Reset an (verwirft den Host-Zustand; lokale Meldung, wenn ein Job abgebrochen wurde). Wird am Anfang von `handle()` und vom `sendStartupCommands()` des Handlers aufgerufen, bevor etwas in die Warteschlange gestellt wird, damit die erneut abgespielte Startsequenz nie verworfen wird |

`_waitHandleIdle(timeout_ms = 50)` gibt `false` zurück, wenn der Tick beim Timeout noch läuft, und der Aufrufer darf dann die Listen oder Stream-Pointer nicht anfassen (ein erzwungenes `resetAll()` verursachte einen `LoadProhibited` in `_handle_stream_selection()`, 2026-11-01). Aufgerufen vom Host-Task selbst gibt es sofort `true` zurück. Es wartet einen echten FreeRTOS-Tick (10 ms bei `CONFIG_FREERTOS_HZ=100`): ein kürzeres Warten ist ein reines Yield, und von LVGL aus (Priorität 15) hat es dem Host-Task (14, gleicher Kern) nie erlaubt, seinen Tick abzuschließen.

**Eingabeüberlauf:** Wenn der Schutz vor Speichermangel eingehende Nachrichten abgelehnt hat, den in der Warteschlange stehenden Befehlen nicht mehr vertraut werden kann. Der Host verwirft alles, einschließlich des Jobs; während eines Jobs sendet er außerdem einen Feed Hold (der Controller führt seine gepufferten Bewegungen weiter aus; Restart setzt ihn danach per Soft-Reset zurück). Es wird einmal pro Vorfall benachrichtigt (die Heap-Angaben nach dem Purge lassen eine Flut von einem Leak unterscheiden), der Status wird erneut veröffentlicht, damit die Anzeigen den Fehler zeigen, und die kritische Meldung wird geöffnet ([firmware_status.md](firmware_status.md)). Solange die Eingabe geschlossen ist, werden Zeilen, die bereits von einem Transport in die Warteschlange gestellt wurden, verworfen, und auch normale Befehle vom CNC-Handbediengerät werden blockiert (die Quittungen der gelöschten Zeilen, die noch im Controller liegen, würden ihnen zugerechnet); nur CNC-Antworten und Realtime-Befehle gehen durch.

**Lokaler Pufferüberlauf (Fall B):** `_purgeOrigin(origin)` leert nur die RX-/TX-Nachrichten und die in der Warteschlange liegenden Skripte einer einzigen Quelle, mit einer lokalen Meldung; der Rest läuft weiter. `_cncResponsesLost()` behandelt verlorene CNC-Antworten oder Zeilen, die nicht an die CNC gesendet wurden (`esp3d_tx_line_lost`, S21): Rücksetzung des Flusses und gestoppte Streams mit einem Fehler. Eine isolierte Eingabezeile, die bei wenig Speicher verworfen wird, wird höchstens einmal alle 10 s gemeldet. Für Logs über abgelehnte Nachrichten und über volle Skriptlisten gilt eine Ratenbegrenzung (1 pro Sekunde mit einer Zählung). Vollständiges Modell: [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Verlorene Zeilen, Eingabe-Overflow und Rücksetzungen".

---

## 12. Auswahl des Ausgabe-Transports (`ESP3DXStream`)

`ESP3DXStream` läuft als **`tftStream` FreeRTOS-Task** (Core 0). Er startet `gcodeHostService` und startet anschließend genau einen Ausgabe-Transport-Client anhand der in NVS persistierten Einstellung für den Ausgabe-Client:

```mermaid
flowchart TD
    BEGIN["ESP3DXStream::begin()"]
    READ["getOutputClient() aus NVS"]

    SER["serialClient.begin()"]
    USB["usbSerialClient.begin()"]
    BT_SPP["btSerialClient.begin()"]
    BT_BLE["btBleClient.begin()"]
    SOCK["esp3dSocketClient.begin()<br/>oder bei WiFi STA an die Netzwerkdienste übergeben"]
    WSC["esp3dWebsocketClient.begin()<br/>oder bei WiFi STA an die Netzwerkdienste übergeben"]
    CDC["usbCdcDeviceClient.begin()<br/>(eigener Task, USB_CDC_DEVICE_FEATURE)"]

    BEGIN --> READ
    READ -->|serial| SER
    READ -->|usb_serial| USB
    READ -->|bt_serial| BT_SPP
    READ -->|bt_ble| BT_BLE
    READ -->|socket_client| SOCK
    READ -->|websocket_client| WSC
    READ -->|usb_cdc_device| CDC
```

Der USB-CDC-Geräteclient (a14) wird hier unabhängig davon, was `[ESP935]` sagt, als CNC-Verbindung gestartet (diese Einstellung gilt für die Rolle des Befehlskanals); er hat eine eigene Task, daher pollt `handle()` ihn nicht.

`handle()` in `ESP3DXStream` pollt alle aktiven Transport-Clients einmal pro Tick (außer `esp3dSocketClient`, der vollständig von seiner eigenen RX-Task gesteuert wird, um ineinandergreifende Schreibvorgänge auf dem TCP-Stream zu vermeiden).

Details zum Lebenszyklus des Transports siehe [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## 13. ACK, Timeout und Fehlerbehandlung

Firmware-Antworten werden in `_parseResponse()` durch `esp3dGcodeHandler.getType()` klassifiziert:

| Antwortklasse | Aktion im Host |
|----------------|----------------|
| `ack` (`ok`) | `gcodeHostFlowOnAck()` — einen Credit freigeben; `wait_for_ack` verlassen, wenn Credits frei sind; `single_command` beenden, wenn `pending_ok == 0`. Nur ein bereits gesendeter Befehl (`wait_for_ack`) kann durch ein ACK beendet werden (a14): ein unerwartetes `ok` (zum Beispiel die Antwort auf das `$I` des Transports) beendete früher den nächsten Einzelbefehl, bevor er gesendet wurde, und ging dadurch verloren |
| `status` (`<...>`, Typ `response`) | Timeout zurücksetzen; der Handler aktualisiert Planner-/RX-Cache aus `\|Bf:\|` |
| `error` (`error:N`) | `gcodeHostFlowOnNack()` — einen Credit freigeben; aktuellen Stream **und** Haupt-Stream auf `error` setzen (`command_rejected`); kein automatischer erneuter Versand |
| Sonstige | Vom Gcode-Host ignoriert (wird als "useless response" protokolliert) |

Ein `error:` ohne ausstehende Credits (out-of-query) wird nur in der Statusleiste angezeigt und beeinflusst den Stream-Zustand nicht.

---

### Echtzeit-Klassifizierung der Client-Eingaben (a14)

Text, der von einem Client empfangen wird (serielle Konsole, telnet, WebUI…), enthält keinen Befehlstyp; der Host klassifiziert ihn einmal, und der Typ wird dann von `stream->realtime` getragen und nie erneut abgeleitet. Ein einzelnes Byte ist Echtzeit, wenn es ein bekannter Echtzeit-Befehl ist **oder ein beliebiges Byte im Bereich 0x80–0xFF**: das grbl-1.1-Protokoll (ebenso grblHAL und FluidNC) reserviert den erweiterten ASCII-Bereich für Echtzeitbefehle, und der Controller verwirft die unbekannten. Würde das Byte mit einem `\n` gesendet, würde der Controller das Byte entfernen und die leere Zeile mit einem `ok` beantworten, das der Host für seinen eigenen ausstehenden Befehl hält (Desync, S20; beobachtet bei einem parasitären `0xFE` auf der seriellen USB-Konsole beim Hochfahren). Steuerzeichen 0x00–0x1F werden nicht umklassifiziert (firmwarespezifische Bedeutung). Ein Echtzeit-Befehl, der mit normaler Priorität in die Warteschlange eingereiht wird (zum Beispiel der `?`-Ping des Socket-Clients), wird ebenfalls ungeschützt gesendet, ohne Zeilen-Credit und ohne ACK-Wartezeit.

---

## 14. Konvention für das Escaping von Befehlen

Bei den Typen `single_command` und `multiple_commands` werden Befehle durch ein nicht escapesetes `;` oder `\n` getrennt. Zeichen, die wörtlich erscheinen sollen, werden geescapt, bevor sie `_add_stream()` erreichen:

| Wörtlich zu sendendes Zeichen | Einschreibung im Befehlsstring |
|-------------------|-----------------------------|
| `;` | `\;` |
| `\` | `\\` |
| `\;` (zwei Zeichen) | `\\\;` |

Jede andere `\x`-Folge wird unverändert übernommen (der Backslash bleibt erhalten). Escapes werden einmalig in `_add_stream()` aufgelöst, bevor der String in `dataStream` gespeichert wird. Dateipfade (`fs_stream`, `sd_stream`) werden nie geescapt oder aufgeteilt.

---

## 15. Wichtige einstellbare Konstanten

Alle Konstanten können pro Board in `bsp/tasks_def.h` überschrieben werden:

| Konstante | Standard | Wirkung |
|----------|---------|--------|
| `ESP3D_GCODE_HOST_TASK_TICK_MS` | 10 ms | Verzögerung zwischen den `handle()`-Aufrufen. **Nicht unter die FreeRTOS-Tick-Periode senken** (`CONFIG_FREERTOS_HZ=100` → mindestens 10 ms; kleinere Werte werden auf `vTaskDelay(0)` gerundet, wodurch die Host-Task mit Priorität 14 in eine Busy-Loop verwandelt wird, die LVGL auf Core 1 verhungern lässt) |
| `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` | 4 | Zustandsautomat-Schritte pro Tick. **Bevorzugter Hebel für den Durchsatz** — 4 ≈ 100 Zeilen/s; 8 ≈ 200 Zeilen/s ohne zusätzliche Weckkosten |
| `ESP3D_COMMAND_TIMEOUT` | 10 000 ms | Timeout ohne Antwort → Stream `error` + `communication_lost`. Nur grblHAL: stattdessen die Homing-Timeout-Einstellung (`esp3d_homing_timeout`, Sekunden, Standard 120, gelesen über `esp3dGcodeHandler.getHomingTimeoutMs()`), solange `firmware_status` `HOME` ist (grblHAL ist während eines Homing-Zyklus still und antwortet erst am Ende auf `$H`), siehe `ack_timeout_ms()` → `linkSilenceTimeoutMs()` (öffentlich, wird auch für den Inaktivitäts-Timeout der seriellen Schnittstelle / USB-Seriell / USB CDC verwendet) |
| `ESP3D_WAIT_ACK_KEEPALIVE_MS` | 2 000 ms | Stille vor dem Senden des Keepalive `?` (sowohl in `wait_for_ack` als auch bei geschlossenem Flow-Gate) |
| `ESP3D_MAX_STREAM_SIZE` | 50 | Maximale Anzahl an Einträgen pro Warteschlange (`_scripts` und `_streams` unabhängig voneinander) |
| `STREAM_CHUNK_SIZE` | Boardabhängig | Puffergröße zum Lesen von Dateien — PSRAM (`heap_caps_malloc(MALLOC_CAP_SPIRAM)`), wenn `ESP3D_PSRAM_FEATURE` gesetzt ist, sonst DRAM |

---

## 16. Fehlercodes (`ESP3DGcodeHostError`)

| Code | Name | Ursache |
|------|------|-------|
| 0 | `no_error` | — |
| 1 | `time_out` | Keine Firmware-Antwort innerhalb von `ESP3D_COMMAND_TIMEOUT` |
| 2 | `data_send` | Sendefehler des Transports |
| 4 | `ack_number` | Abweichende ACK-Folge |
| 5 | `memory_allocation` | `malloc` gab `nullptr` zurück |
| 10 | `unknow` | Nicht klassifizierter Fehler |
| 11 | `file_not_found` | Datei existiert nicht im Dateisystem |
| 12 | `file_system` | Zugriffs- oder Stat-Fehler im Dateisystem |
| 13 | `empty_file` | Dateigröße beträgt 0 |
| 14 | `access_denied` | Öffnen der Datei verweigert |
| 15 | `cursor_out_of_range` | `fseek` auf die Cursor-Position fehlgeschlagen |
| 16 | `list_full` | Warteschlange hat die Kapazität von `ESP3D_MAX_STREAM_SIZE` erreicht |
| 17 | `aborted` | Stream auf Benutzeranforderung abgebrochen |
| 18 | `command_too_long` | Zeile überschreitet 255 Bytes |
| 19 | `no_connection` | Zum Sendezeitpunkt kein Ausgabeclient konfiguriert |
| 20 | `command_rejected` | Firmware gab `error:N` zurück (negatives ACK einer Zeile) |

---

## 17. Zusammenfassung der Komponenteninteraktion

```mermaid
graph TB
    subgraph gcode_host_module["gcode_host-Modul"]
        XS["ESP3DXStream<br/>streamTask · Core 0"]
        GHS["ESP3DGCodeHostService<br/>gcode_host_task · Core 0"]
        FLOW["gcodeHostFlow*<br/>CNC / None / 3D-Stub"]
    end

    CMD["ESP3DCommands"]
    FS["ESP3DGlobalFileSystem"]
    VAL["ESP3DValues<br/>job_status · job_progress<br/>job_duration · status_bar_label"]
    TRANS["Übersetzungs-Service"]
    NOTIF["Benachrichtigungs-Service"]
    GH["ESP3DGCodeHandlerService<br/>pro Firmware-Ziel"]
    TC["Aktiver Transport-Client<br/>seriell / USB / BT / Socket"]

    XS  -->|"begin + handle"| GHS
    XS  -->|begin| TC
    GHS <-->|"gcodeHostFlow*()"| FLOW
    GHS -->|"öffnen / lesen / schließen"| FS
    GHS -->|"set_value"| VAL
    GHS -->|translate| TRANS
    GHS -->|"sendMSG"| NOTIF
    GHS <-->|"RX verarbeiten + klassifizieren"| GH
    GHS -->|dispatch| CMD
    CMD -->|"an den Client senden"| TC
    TC  -->|RX-Nachrichten| GHS
```

## 18. Build-Hinweise

- **PSRAM:** wenn `ESP3D_PSRAM_FEATURE` definiert ist, wird der Lesepuffer für Dateien über `heap_caps_malloc(MALLOC_CAP_SPIRAM)` aus dem PSRAM alloziert. Ohne PSRAM wird ein festes DRAM-Array mit `STREAM_CHUNK_SIZE` Byte verwendet.
- **Auswahl des CMake-Flows:** `cmake/features.cmake` fügt den richtigen Include-Pfad hinzu (`-I main/target/<family>/modules/gcode_host`), damit pro Zielfamilie genau eine `esp3d_gcode_host_flow.cpp` kompiliert wird. Siehe [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) für die vollständige CMake-Zuordnung.
- **Benachrichtigungs-Slots von FreeRTOS:** `CONFIG_FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES` muss **≥ 4** sein (wake=0, pause=1, resume=2, abort=3). Ein `static_assert` innerhalb von `_handle_notifications()` erzwingt dies zur Compile-Zeit.
- **Speicherbeschränkungen:** siehe [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für Hinweise zur Heap-Fragmentierung, die für die Allokationen von Stream-Knoten und Nachrichten relevant sind.
- **Protokollierung:** Die Instrumentierung des Flows verwendet `esp3d_log` (Standard-Level verbose, in jedem Build vorhanden). Siehe [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) für Protokollierungsstufen und Backend-Konfiguration.
