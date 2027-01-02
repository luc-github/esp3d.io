---
title: "CNC GCode Host Flow — Flow-Control-Modul"
---

# CNC GCode Host Flow — Flow-Control-Modul

Das Modul `cnc_gcode_host_flow` ist das **CNC-spezifische Flow-Control-Gate** für das GCode-Streaming in der Pibot-Firmware des CNC-Handbediengeräts. Es erzwingt vier gleichzeitige Prüfbedingungen, bevor eine GCode-Zeile mit normaler Priorität an den CNC-Controller übertragen werden darf, verfolgt die Zeilen in Bearbeitung in einem Ringpuffer fester Größe und stellt die Credit-Verwaltung über eine threadsichere Schnittstelle bereit.

**Diese zuerst lesen:**

- [`gcode_host.md`](gcode_host.md) — Übersicht des zentralen Schedulers; Schichtentabelle; Dual-Queue-System; Stream-Zustandsmaschine
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — warum die Flow-Schicht zur Compile-Zeit vom Kern getrennt wird; CMake-Auswahl; zukünftiger Pfad für 3D-Drucker; Performance-Regeln
- [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — Details zur Host-Zustandsmaschine; Pause-/Abbruch-Semantik; ACK/Timeout/Keepalive; Verhinderung von Livelock durch Gate-Yield

---

## Was dieses Modul leistet

`main/target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp` implementiert die Flow-Control-Schnittstelle, die der Kern [gcode_host](gcode_host.md) für alle CNC-Firmware-Familien (FluidNC, grblHAL, GRBL) benötigt. Sie:

- Verfolgt die Anzahl der gesendeten, aber noch nicht bestätigten Zeilen (`ok`-Credit) in `s_pending_ok`.
- Verfolgt die Summe der Bytes auf der Leitung aller Zeilen in Bearbeitung in einem Ring fester Größe (`s_inflight_bytes`), unabhängig von der Aktualität von `|Bf:|`.
- Prüft jede ausgehende GCode-Zeile über `gcodeHostFlowCanSendLine()` gegen vier Bedingungen.
- Aktualisiert die Verwaltung beim Senden (`gcodeHostFlowOnLineSent`), bei positiver Bestätigung (`gcodeHostFlowOnAck`) und bei negativer Bestätigung (`gcodeHostFlowOnNack`).
- Bietet einen sicheren Reset-Pfad für mehrere Tasks (`gcodeHostFlowReset`) für Purge und Notaus.

Dringender / Echtzeitverkehr (`ESP3DMessagePriority::high`) ruft dieses Modul **niemals** auf — er läuft direkt über `_forwardUrgent()`. Siehe [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md).

---

## Einordnung in die Architektur

```mermaid
graph TD
    subgraph "Auswahl zur Build-Zeit - CMake"
        CNC["<b>target/cnc/modules/gcode_host/</b><br/>esp3d_gcode_host_flow.cpp<br/>← dieses Modul"]
        NONE["target/none/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(tolerante Stubs)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(Stub - Marlin künftig ⬜)"]
    end

    subgraph "Core GCode Host (shared)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/<br/>esp3d_gcode_host_service.cpp"]
    end

    subgraph "CNC-Firmware-Handler"
        GRBLHAL["cnc_grblhal<br/>esp3d_gcode_handler_service"]
        FLUIDNC["cnc_fluidnc<br/>esp3d_gcode_handler_service"]
        GRBL["cnc_grbl<br/>esp3d_gcode_handler_service"]
    end

    HOST -- "gcodeHostFlowCanSendLine()" --> CNC
    HOST -- "gcodeHostFlowOnLineSent()" --> CNC
    HOST -- "gcodeHostFlowOnAck()" --> CNC
    HOST -- "gcodeHostFlowOnNack()" --> CNC
    HOST -- "gcodeHostFlowReset()" --> CNC
    HOST -- "gcodeHostFlowAtInFlightCap()" --> CNC
    CNC -- "esp3dGcodeHandler.getStreamMaxInFlight()\ngetStreamPlannerBlocksFree()\ngetStreamRxBufferSize()\ngetStreamRxBytesFree()\nhasAck()" --> FLUIDNC
    CNC -. "same interface" .-> GRBLHAL
    CNC -. "same interface" .-> GRBL
```

CMake verlinkt **genau eine** Flow-Implementierung pro Build (`cmake/features.cmake`):

```text
TARGET_FW_GRBL / GRBLHAL / FLUIDNC  →  target/cnc/modules/gcode_host/
TARGET_FW_MARLIN / REPETIER / …     →  target/3dprinter/modules/gcode_host/   (stub)
TARGET_FW_NONE                      →  target/none/modules/gcode_host/         (stubs)
```

Es gibt keine Polymorphie zur Laufzeit. Include-Pfad: `-I main/target/<family>/modules/gcode_host`.

---

## Interner Zustand

Alle Zustände sind statisch und werden durch einen einzigen Blatt-Mutex geschützt:

| Variable | Typ | Beschreibung |
|---|---|---|
| `s_pending_ok` | `uint8_t` | Gesendete Zeilen, bei denen `hasAck()` true ist, abzüglich der empfangenen `ok`/`error:`. Begrenzt auf 255. |
| `s_inflight_len[kInFlightRingSize]` | `uint16_t[8]` | Fester Ringpuffer: Byte-Länge auf der Leitung pro noch nicht abgeschlossener Zeile. |
| `s_inflight_head` | `uint8_t` | Index des ältesten Eintrags im Ring. |
| `s_inflight_count` | `uint8_t` | Anzahl gültiger Einträge im Ring. |
| `s_inflight_bytes` | `uint16_t` | Laufende Summe der Bytes auf der Leitung für alle noch nicht abgeschlossenen Zeilen. |
| `s_last_block_log_ms` | `uint32_t` | Zeitstempel zum Drosseln der `Flow block`-Logausgabe. |
| `s_flow_mutex` | `pthread_mutex_t` | Blatt-Mutex — während er gehalten wird, wird kein anderer Lock des Projekts erworben. |

**Wichtige Konstanten:**

| Konstante | Wert | Zweck |
|---|---|---|
| `kPlannerBlocksThreshold` | `5` | Der Planner gilt als voll, wenn so viele oder weniger freie Blöcke vorhanden sind. Gleicher Wert wie in `jog_screen.cpp`. |
| `kFlowBlockLogIntervalMs` | `500 ms` | Mindestintervall zwischen wiederholten `Flow block`-Logmeldungen (verhindert eine UART-Überflutung bei 10-ms-Wiederholungen). |
| `kInFlightRingSize` | `8` | Ringkapazität. Muss die `getStreamMaxInFlight()` einer beliebigen Firmware strikt übertreffen (derzeit 4). |

---

## Die vier Flow-Gates

`gcodeHostFlowCanSendLine()` prüft vier Bedingungen nacheinander. Alle müssen erfüllt sein:

```mermaid
flowchart TD
    A([gcodeHostFlowCanSendLine\nline_len]) --> B{pending_ok ≥\nmax_in_flight?}
    B -- Ja --> BLOCK1["Block: 'in-flight cap'\nlog_flow_block() gedrosselt"]
    B -- Nein  --> C{planner_blocks_free ≤\nkPlannerBlocksThreshold?}
    C -- Ja --> BLOCK2["Block: 'planner full'\nlog_flow_block() gedrosselt"]
    C -- Nein  --> D{"inflight_bytes + wire_len\n> rx_buffer_size?\n(nur wenn rx_capacity > 0)"}
    D -- Ja --> BLOCK3["Block: 'rx window'\nlog_flow_block() gedrosselt"]
    D -- Nein  --> E{"wire_len > rx_bytes_free?\n(nur wenn rx_free > 0)"}
    E -- Ja --> BLOCK4["Blockierung: 'rx bytes'\nlog_flow_block() gedrosselt"]
    E -- Nein  --> OK(["return true\n- Senden erlaubt"])

    BLOCK1 --> RET(["return false"])
    BLOCK2 --> RET
    BLOCK3 --> RET
    BLOCK4 --> RET
```

**Gate-Quellen:**

| Gate | Quelle | Firmware-Werte |
|---|---|---|
| **`ok`-Credit** | `s_pending_ok` vs `esp3dGcodeHandler.getStreamMaxInFlight()` | FluidNC / grblHAL: 4 |
| **Planner-Blöcke** | `esp3dGcodeHandler.getStreamPlannerBlocksFree()` — ganzzahliger Cache, aktualisiert aus `\|Bf:blocks\|` in `processStatus()` | Gate inaktiv bis zum ersten Bericht |
| **RX-Fenster (hart)** | `s_inflight_bytes + wire_len` vs `getStreamRxBufferSize()` | grblHAL: 1024 B, FluidNC: 256 B. Hängt nicht von der Aktualität von `\|Bf:\|` ab. |
| **RX-Bytes-Snapshot** | `wire_len` vs `getStreamRxBytesFree()` — aus dem letzten Feld `\|Bf:bytes\|` | Gate inaktiv bis zum ersten Statusbericht |

Wenn blockiert wird, gibt `gcodeHostFlowCanSendLine()` `false` zurück, und der Host speichert die ausstehende Zeile pro Stream (`_flow_pending_line` / `_flow_pending_cursor`) und gibt anschließend an `ready_to_read_cursor` zurück — so können in der Warteschlange liegende Skripte (z. B. der GRBL-`?`-Poller, der `|Bf:|` aktualisiert) laufen und das Gate wieder öffnen. Siehe [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) §"Flow-gate yield".

---

## Öffentliche API

Alle Funktionen sind in `esp3d_gcode_host_flow.h` deklariert (Include-Pfad aus CMake). Sie werden aus der GCode-Host-Task aufgerufen, außer `gcodeHostFlowReset()`, das auch aus Purge-/Notfallpfaden in beliebigen Tasks aufgerufen wird.

### `gcodeHostFlowReset()`

Setzt `s_pending_ok` atomar auf null, leert den In-Flight-Ring und setzt `s_inflight_bytes` zurück. Threadsicher in jedem Task. Verhindert Races vom Typ "Phantom-Credit / Überlauf des RX-Fensters" zwischen der Host-Task und den Purge-/Notfallpfaden.

**Aufruf aus:** Streamstart, Abbruch, `_clearAllStreams`, Timeout-Fehlerpfad.

---

### `gcodeHostFlowPendingOk()`

Gibt `s_pending_ok` unter Sperre zurück. Der Host entscheidet damit, ob er in `wait_for_ack` wechselt.

---

### `gcodeHostFlowAtInFlightCap()`

Gibt `true` zurück, wenn `s_pending_ok >= getStreamMaxInFlight()`. Wird vom Host nach einem erfolgreichen Senden aufgerufen, um zwischen dem Wechsel nach `wait_for_ack` (gesättigt) und dem direkten Anhängen der nächsten Zeile zu entscheiden.

---

### `gcodeHostFlowOnLineSent(cmd)`

Wird unmittelbar nach dem Weiterleiten einer Zeile an den Transport aufgerufen. Wenn `hasAck(cmd)` `true` ist (kein Realtime-Kommando), erhöht es `s_pending_ok` um eins und legt die Byte-Länge auf dem Draht (`strlen(cmd)`, die die vom Host angehängte `'\n'` bereits enthält) in den In-Flight-Ring.

Realtime-Kommandos (`?`, `!`, `~`, `0x18`, …) geben aus `hasAck()` `false` zurück und verbrauchen keinen Credit.

---

### `gcodeHostFlowOnAck()`

Wird beim Empfang von `ok` aufgerufen. Verringert `s_pending_ok` (Minimum 0), entfernt den ältesten Ringeintrag und reduziert `s_inflight_bytes`.

---

### `gcodeHostFlowOnNack()`

Wird beim Empfang von `error:N` aufgerufen. Gleiche Credit-Verrechnung wie bei `gcodeHostFlowOnAck()` — `error:N` ist die **negative Quittung von genau einer Zeile** und gibt einen Credit frei. Der Stream-Abbruch (Anhalten des Auftrags, Einfügen des Stopp-Skripts) ist Aufgabe des Hosts.

---

### `gcodeHostFlowOnError()` *(interne Verknüpfung)*

Ruft `gcodeHostFlowReset()` auf. Wird vom Host bei einem Timeout oder bei der Erkennung eines Verbindungsverlusts aufgerufen.

---

## Modell der Threadsicherheit

```mermaid
graph LR
    HT["GCode-Host-Task\n(Core 0)"]
    PT["Purge / Notfallpfad\n(beliebiger Task)"]
    MU["s_flow_mutex\n(pthread-Blatt-Mutex)"]

    HT -- "CanSendLine\nOnLineSent\nOnAck · OnNack\nAtInFlightCap\nPendingOk" --> MU
    PT -- "Reset" --> MU
```

`s_flow_mutex` ist eine **Blatt-Mutex**: Beim Akquirieren wird keine andere Projektsperre gehalten. Die einzige Arbeit, die unter der Sperre ausgeführt wird, ist Ganzzahlarithmetik, das Lesen von `millis()` und Log-Aufrufe — keine Speicherallokierung, kein I/O, keine FreeRTOS-API.

Die Mutex verhindert die Race Condition aus §2.15: Ein `gcodeHostFlowReset()`, das von einem Purge-Pfad mitten im Ack auf dem Host-Task eintrifft, würde sonst einen bereits auf null gesetzten Zähler dekrementieren oder `s_inflight_bytes` inkonsistent mit `s_pending_ok` hinterlassen.

---

## Datenfluss — Lebenszyklus einer Zeile

```mermaid
sequenceDiagram
    participant HOST as GCode-Host-Task
    participant FLOW as cnc_gcode_host_flow
    participant HANDLER as esp3dGcodeHandler
    participant CNC as CNC-Controller

    HOST->>FLOW: gcodeHostFlowCanSendLine(len)
    FLOW->>HANDLER: getStreamMaxInFlight()
    FLOW->>HANDLER: getStreamPlannerBlocksFree()
    FLOW->>HANDLER: getStreamRxBufferSize()
    FLOW->>HANDLER: getStreamRxBytesFree()
    FLOW-->>HOST: true / false

    alt Gate offen - Senden erlaubt
        HOST->>CNC: cmd\n senden (über Transport)
        HOST->>FLOW: gcodeHostFlowOnLineSent(cmd)
        FLOW->>HANDLER: hasAck(cmd)
        alt hasAck == true (normale Zeile)
            FLOW->>FLOW: s_pending_ok++\ninflight_push(strlen(cmd))
        end
        HOST->>FLOW: gcodeHostFlowAtInFlightCap()
        FLOW-->>HOST: wait_for_ack betreten?

        CNC-->>HOST: "ok" oder "error:N"
        alt ok
            HOST->>FLOW: gcodeHostFlowOnAck()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
        else error:N
            HOST->>FLOW: gcodeHostFlowOnNack()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
            note over HOST: Host setzt den Stream in den Fehlerzustand
        end
    else Gate geschlossen - yield
        HOST->>HOST: speichern in _flow_pending_line\nyield → ready_to_read_cursor
    end
```

---

## Internes des In-Flight-Ringpuffers

Der Ring speichert die Byte-Länge auf der Leitung von jeder noch nicht bestätigten Zeile, damit das harte RX-Fenster-Gate nicht von veralteten `|Bf:|`-Meldungen abhängt.

```
Slots:  [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
               ^head               ^(head+count-1) % 8
               (oldest)            (newest)
```

- **`inflight_push(wire_len)`** — hängt bei `(head + count) % kInFlightRingSize` an. Ein Überlauf des Rings (dürfte nie auftreten — der Ring ist größer als `max_in_flight`) wird mit `esp3d_log_e` protokolliert, und der Slot wird übersprungen, anstatt `s_inflight_bytes` stillschweigend zu beschädigen.
- **`inflight_pop()`** — entfernt am `head`, verschiebt `head` weiter und zieht die frei gewordene Länge von `s_inflight_bytes` ab. Auf einem leeren Ring bleibt die Aktion ohne Wirkung und ohne Fehlermeldung.
- Beide Helfer sind `static` (intern in der Datei) und müssen unter `s_flow_mutex` aufgerufen werden.

---

## Interaktion des Gates mit der Host-Zustandsmaschine

Das Flow-Modul steuert die Zustandsmaschine nicht; es ist ein reines Gate, das an zwei festen Punkten in `send_gcode_command` (TX-Pfad) und `_parseResponse` (RX-Pfad) aufgerufen wird.

```mermaid
stateDiagram-v2
    ready_to_read_cursor --> read_cursor
    read_cursor --> send_gcode_command : G-code-Zeile gelesen

    send_gcode_command --> wait_for_ack : AtInFlightCap() == true\noder single_command wartet immer
    send_gcode_command --> ready_to_read_cursor : Gate offen, Credits verfügbar

    state send_gcode_command {
        [*] --> check_gate : CanSendLine(len)
        check_gate --> transmit : Gate offen
        check_gate --> yield_pending : Gate geschlossen
        transmit --> on_sent : OnLineSent(cmd)
        yield_pending --> [*] : _flow_pending_line speichern\nzu ready_to_read_cursor zurückkehren
    }

    wait_for_ack --> ready_to_read_cursor : OnAck() / OnNack()
    wait_for_ack --> error : Timeout → OnError() → Reset()
```

Der Zweig `yield_pending` ist der Mechanismus zur Verhinderung von Livelocks. Ohne ihn würde der nicht unterbrechbare Zustand `send_gcode_command` für immer blockieren, wenn der Planner voll ist — das Statusabfrage-Skript `?`, das `|Bf:|` aktualisieren würde, kann nie ausgeführt werden, solange die Zustandsmaschine dort feststeckt.

---

## Beziehung zum `none`-Target-Stub

`main/target/none/modules/gcode_host/esp3d_gcode_host_flow.cpp` stellt leere No-ops für alle öffentlichen Funktionen bereit. `gcodeHostFlowReset()` ist ein leerer Rumpf. Das `hasAck()` des `none`-Handlers gibt bedingungslos `true` zurück, sodass alle Sends ohne ein Credit-Tracking erfolgreich sind. Ausgewählt für `TARGET_FW_NONE` (headless-/CI-Build-Test-Konfigurationen).

---

## Logging-Konvention

Alle Log-Aufrufe verwenden `esp3d_log` (standard verbose, immer kompiliert). Die Logs bleiben während des Bring-up in normalen `idf.py monitor`-Sitzungen sichtbar.

| Log-Tag | Rate | Inhalt |
|---|---|---|
| `Flow sent` | Jede übertragene Zeile | `pending`, `bf`, `rx`, `inflight_bytes`, `ack`-Flag |
| `Flow ack` | Jedes empfangene `ok` | `pending`, `bf`, `rx`, `inflight_bytes` |
| `Flow nack` | Jedes empfangene `error:N` | `pending`, `inflight_bytes` |
| `Flow block` | Gedrosselt — max. 1 pro 500 ms | Reason-String, Zeilenlänge, alle Zähler |
| `Flow reset` | Beim Reset, wenn `pending_ok > 0` | Vorheriger `pending_ok`-Wert |
| `Flow error` | Bei `gcodeHostFlowOnError()` | Fester String |

Um die Flow-Logs zum Schweigen zu bringen, sobald das Streaming validiert ist, benennen Sie `esp3d_log(` → `esp3d_log_d(` nur innerhalb von `esp3d_gcode_host_flow.cpp` um. Siehe [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md).

---

## Performance-Vorgaben

- **Keine Heap-Allokierung** pro Zeile. Alle Zustände sind statisch (Ring-Array + einfache Ganzzahlen).
- **Kein String-Parsing** innerhalb von `gcodeHostFlowCanSendLine()`. Der Handler pflegt Integer-Caches (`_stream_planner_blocks`, `_stream_rx_bytes`), die von `processStatus()` aktualisiert werden.
- Gate-Kosten pro Zeile: ein `pthread_mutex_lock` + vier Ganzzahlvergleiche + ein `pthread_mutex_unlock`. Vernachlässigbar gegenüber dem 10-ms-Host-Tick und der I/O-Latenz des Transports.
- `kInFlightRingSize` (8) muss strikt größer als `getStreamMaxInFlight()` der Firmware sein (derzeit 4). Wenn `max_in_flight` erhöht wird, muss die Ringgröße entsprechend angepasst werden.
- Virtuelle Methoden, `std::function` und Heap-Allokierung pro Zeile sind in diesem Modul verboten — siehe `gcode_host_architecture.md` §"Performance rules".

---

## Siehe auch

| Dokument | Beziehung |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Vollständiges gcode_host-Modul: Scheduler, Warteschlangensystem, Stream-Datenstrukturen, Zustandsmaschine |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Schichten-Tabelle, CMake-Auswahl, Zukunft des 3D-Druckers, Performance-Regeln |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Details zur Zustandsmaschine, ACK/Timeout/Keepalive, Livelock-Fix durch Gate-Yield, Cursor-Rewind beim Fortsetzen |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | FluidNC-Handler — `processStatus()`, `hasAck()`, `getStreamMaxInFlight()`, Puffer-Cache |
| [`cnc_grblhal.md`](cnc_grblhal.md) | grblHAL-Handler — gleiche Schnittstelle, andere RX-Puffergröße (1024 B) |
| [`cnc_grbl.md`](cnc_grbl.md) | GRBL-Handler |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Urgent-Bypass (`_forwardUrgent`) — warum Daten mit hoher Priorität nie die Flow-Funktionen aufrufen |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Transport-Lifecycle; wie `gcodeHostFlowReset()` in die Wiederherstellung nach Verbindungsverlust passt |
