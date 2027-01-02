---
title: "CNC-Firmware-Integration"
---

# CNC-Firmware-Integration

## Zweck

Das Modul `CNC_Firmware_Integration` ist die **bidirektionale Brücke zwischen der Firmware des Handbediengeräts und dem angeschlossenen CNC-Controller**. Es ist verantwortlich für:

- Das Planen, Takten und Bestätigen jedes ausgehenden G-code- oder ESP-Befehls über eine Prioritäts-Warteschlange und die FreeRTOS-Streaming-Engine (`ESP3DGCodeHostService`).
- Das Parsen von Antworten des Firmware-Protokolls (Statusberichte, `ok`/`error`-Bestätigungen, Dateilisten, Parser-Status) und das Veröffentlichen der decodierten Werte im beobachtbaren `ESP3DValues`-Store, damit die Weboberfläche in Echtzeit reagiert.
- Das Erzwingen von Flow-Control-Gates vor jeder übertragenen Zeile, um ein Überlaufen des RX-Puffers und der Planer-Warteschlange des Controllers zu vermeiden.
- Das Verwalten des firmwarefamilienspezifischen Session-Lebenszyklus (Startsequenzen, MPG-Token-Aushandlung, Statusabfragen).

Das Modul wird **einmal pro Firmware-Ziel kompiliert**. CMake wählt zur Build-Zeit genau einen Firmware-Handler und eine Flow-Control-Implementierung — es gibt keinen Overhead durch Polymorphismus zur Laufzeit.

Derselbe Kern (`ESP3DGCodeHostService`, `ESP3DXStream`) bedient auch die **3D-Drucker-Domäne**: Ein Marlin-Handler und eine 3D-Drucker-Flow-Schicht existieren als Grundlage (`main/target/3dprinter/`). Repetier und Smoothieware sind nur Platzhalter (`description.txt`, kein Code).

---

## Architekturübersicht

### Position des Moduls im Firmware-Stack

```mermaid
graph TD
    subgraph Producers["Befehlserzeuger"]
        UI["UI-Ansichten\njog / status / macros / probe"]
        CMD["ESP3DCommands\nESP700 / ESP701"]
        HTTP["HTTP / WebSocket\nHandler"]
        MACRO["Makro-Manager\nSD-/Flash-Skripte"]
    end

    subgraph CNC_Firmware_Integration["CNC-Firmware-Integration"]
        XS["ESP3DXStream\nTransport-Orchestrator"]
        GHS["ESP3DGCodeHostService\nScheduler · Zustandsmaschine · Datei-I/O"]
        FLOW["gcodeHostFlow*\nFlow-Control-Gates"]
        HANDLER["ESP3DGCodeHandlerService\nFirmware-Protokoll-Handler"]
    end

    subgraph Transports["Ausgabetransporte - einer aktiv"]
        SER["Serielle UART"]
        USB["USB seriell"]
        BT["BT SPP / BLE"]
        SOCK["Socket / WebSocket"]
    end

    subgraph Values["Core - ESP3DValues"]
        EV["esp3dXValues\nObservable state store"]
    end

    UI & CMD & HTTP & MACRO -->|msg verarbeiten| GHS
    XS --> GHS
    XS --> Transports
    GHS <-->|gcodeHostFlow*| FLOW
    GHS <-->|RX klassifizieren / senden| HANDLER
    HANDLER -->|set_value| EV
    EV -->|Registrierungen| UI
    GHS -->|Verteilen| Transports
    Transports <-->|Bytes| CNC["CNC-Firmware\nFluidNC / grblHAL / GRBL"]
```

### Auswahl der Ebene zur Build-Zeit

```mermaid
graph LR
    subgraph Core["Kern - gemeinsam für alle Targets"]
        GHS2["ESP3DGCodeHostService\nmain/modules/gcode_host/"]
        XS2["ESP3DXStream\nmain/modules/gcode_host/"]
    end

    subgraph Flow["Flow-Ebene - pro Build eine kompiliert"]
        CNC_F["CNC-Flow\ntarget/cnc/modules/gcode_host/\nok-Credit + Planner + RX-Gates"]
        PRN_F["3D-Drucker-Flow\ntarget/3dprinter/modules/gcode_host/\nok-Credit + RX-Fenster"]
        NONE_F["None-Flow\ntarget/none/modules/gcode_host/\nPermissive Stubs"]
    end

    subgraph Handler["Handler - pro Build eine kompiliert"]
        FNC["cnc_fluidnc\ntarget/cnc/fluidnc/"]
        GBH["cnc_grblhal\ntarget/cnc/grblhal/"]
        GBL["cnc_grbl\ntarget/cnc/grbl/"]
        MRL["marlin (Grundlage)\ntarget/3dprinter/marlin/"]
        NONE_H["none_target\ntarget/none/"]
    end

    GHS2 -->|gcodeHostFlow*| Flow
    GHS2 -->|esp3dGcodeHandler.*| Handler
```

---

## Dual-Queue-System

Der Host-Dienst verwaltet zwei unabhängige Stream-Warteschlangen, die jeden 10-ms-Tick verarbeitet:

```mermaid
graph TB
    subgraph Scripts["_scripts - sofortige / Prioritäts-Warteschlange"]
        S1["single_command"]
        S2["multiple_commands"]
        S3["fs_script / sd_script"]
    end

    subgraph Streams["_streams - Warteschlange für langlaufende Datei-Jobs"]
        M1["fs_stream - Job 1"]
        M2["fs_stream - Job 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Aktiver Stream\n_current_stream_ptr"]

    Scripts -->|"hat Vorrang"| SEL
    Streams -->|"Fallback, wenn _scripts leer ist"| SEL
    SEL --> ACT
```

Skripte verdrängen Datei-Streams in den Zuständen `ready_to_read_cursor` oder `paused` immer. Ein Datei-Stream, der während der Skriptausführung pausiert wurde, wird automatisch fortgesetzt, sobald die Skript-Warteschlange leer gelaufen ist.

---

## Stream-Zustandsmaschine

Jeder in der Warteschlange stehende Stream durchläuft die folgenden Zustände (maximal 4 Schritte pro 10-ms-Tick):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor : Datei geöffnet / Befehl bereit
    ready_to_read_cursor --> read_cursor : keine ausstehende Anfrage
    ready_to_read_cursor --> pause : Pause angefordert
    read_cursor --> send_gcode_command : G-code-Zeile gelesen
    read_cursor --> end : Cursor == totalSize
    send_gcode_command --> wait_for_ack : Obergrenze für laufende Befehle erreicht
    send_gcode_command --> ready_to_read_cursor : Danksagungen verfügbar
    send_gcode_command --> ready_to_read_cursor : Fluss-Gate geschlossen - Zeile abgeben + speichern
    wait_for_ack --> ready_to_read_cursor : ok empfangen
    wait_for_ack --> wait_for_ack : 2 s Stille, Echtzeit? keepalive
    wait_for_ack --> error : Fehler empfangen, Befehl abgelehnt
    wait_for_ack --> error : Timeout 10 s, Verbindung verloren
    pause --> paused
    paused --> resume : Fortsetzungsbenachrichtigung
    resume --> paused : _resume_pending gesetzt
    error --> end
    end --> [*]
```

Das Keepalive `?` wird über den Pfad mit hoher Priorität gesendet (ohne Flow-Credit), sodass der 10-s-Timeout nur bei einer toten Verbindung ausgelöst wird und nicht während eines Feed-Hold oder einer langen Verweilzeit. Derselbe 2-s-Ping schützt ein geschlossenes Flow-Gate: Bleiben die Pings 10 s lang unbeantwortet, wird die Verbindung als verloren erklärt. Ein `error:` ist ein negatives Ack von genau einer Zeile: Ein Credit wird freigegeben, der aktuelle Stream und der Haupt-Datei-Stream gehen in den Zustand `error` (`command_rejected`); es gibt kein erneutes Senden. Details: [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "ACK, timeout, and errors".

---

## CNC-Flow-Control-Gates

`gcodeHostFlowCanSendLine()` prüft vier Bedingungen, bevor eine normale G-Code-Zeile gesendet werden darf:

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"Planer-Blöcke > Schwellwert?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ rx_bytes_free Snapshot?"}
    OK["✅ Senden möglich"]
    BLOCK["🚫 an ready_to_read_cursor abgeben\n(Zeile speichern - Skripte aktualisieren Bf)"]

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

| Gate | Schwellenwert |
|------|-----------|
| **ok credit** | `getStreamMaxInFlight()` — 4 bei FluidNC / grblHAL / GRBL |
| **Planer-Puffer** | ≤ 5 freie Blöcke → blockiert (`kPlannerBlocksThreshold`) |
| **RX-Fenster (hart)** | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B, GRBL: standardmäßig 128 B, aktualisiert aus `[OPT:]` |
| **RX-Bytes-Momentaufnahme** | `|Bf:bytes|` aus dem letzten Statusbericht |

Der 3D-Drucker-Flow (Marlin-Vorarbeit) behält nur die ok credit (1 Zeile in der Übertragung) und dasselbe RX-Fenster mit Zeichenzählung (120 B): klassisches Marlin hat keinen `|Bf:|`-Planerbericht.

---

## Vergleich der Firmware-Handler

| Funktion | `cnc_grbl` | `cnc_fluidnc` | `cnc_grblhal` |
|---------|-----------|--------------|---------------|
| Statusberichte | `?` in Intervallen abfragen | Automatische Meldung (`$Report/Interval`) | `?` abfragen / automatische Meldung (`$481`) |
| SD-Karten-Dateien | Nur SD des Handbediengeräts (gestreamt) | Firmware-SD (`$SD/Run=`) | Firmware-SD (Firmware-Run-Befehl) |
| MPG-Tokenmaschine | Nein | Nein | Ja (4 Zustände, `0x8B`) |
| Homing-Abfragen | Nur `$22` | Pro Achse (`$/axes/x/homing/…`) | `$22` + `$44`–`$49` |
| Fehlerformat | `error:N` (Codes 1–38) | `error:N` (Codes 1–152) | `error:N` (Codes 1–88, 253) |
| Alarmformat | `ALARM:N` (Codes 1–9) | `[MSG:ERR:…]` ausführlich | `ALARM:N` (Codes 1–21) |
| RX-Puffer | 128 B (aus `[OPT:]`) | 256 B | 1024 B |
| Startphasen | 4-phasig | 6-phasig | 10-phasig |
| Makro-Ausführung | Streaming von der SD des Handbediengeräts | `$SD/Run=<path>` | Firmware-Run-Befehl |

---

## Priorität und Umgehung bei Dringlichkeit

Nachrichten mit hoher Priorität umgehen die Flusskontrolle vollständig:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUurgent(msg)\nBypass-Fluss - TX vorne\n(Echtzeit: !, ~, 0x18, 0x85, ?)"]
    QUEUE["Normale RX-Warteschlange\nStream-Zustandsmaschine + Flusssteuerung"]

    MSG --> CHK
    CHK -- Ja --> URG
    CHK -- Nein  --> QUEUE
```

---

## Verlorene Zeilen, Eingabeüberlauf und Resets

Eine Zeile, die auf dem Weg zum oder vom Controller verloren geht, stört die ok-Credit-Verrechnung (ein `ok` kommt nie oder kommt für eine Zeile, die der Host nicht kennt). Der Host behandelt jeden Verlust ausdrücklich, statt auf ein Timeout zu warten. Die Erkennung arbeitet ohne Speicherallokierung und funktioniert aus jedem Task heraus (`main/core/esp3d_client.cpp`); der Host-Task verbraucht die Flags in `handle()`.

| Ereignis | Erkennung | Reaktion des Hosts |
|---|---|---|
| **Speichersättigung** (Fall A) — eine Eingabezeile wird abgelehnt, weil der Heap unter der Zulassungsreserve liegt (6144 B frei / 2048 B größter Block; CNC-Link: lebenswichtige Zeilen bis 3072 / 1024 B) | `esp3d_rx_overflow_raise()` | Vollständiges Leeren aller Warteschlangen, kritische Meldung, **Eingabe geschlossen**: Jede Eingabe bis auf den CNC-Link und einzelne Sicherheits-Realtime-Befehle (`! ~ ? 0x18 0x85`) wird abgelehnt, bis der Benutzer Restart oder Recover drückt. Das Firmware-Statussymbol und der Firmware-Statusbildschirm zeigen `ERROR`, solange die Eingabe geschlossen ist |
| **Lokaler Pufferüberlauf** (Fall B) — eine Warteschlange einer Quelle ist voll, während der Speicher in Ordnung ist | `esp3d_rx_buffer_lost(origin)` | Nur diese Quelle wird geleert, nicht blockierende Meldung; ein SD-Job aus einer anderen Quelle läuft weiter |
| **Zeile für den Controller nicht gesendet** (Schreibfehler, TX-Warteschlange des CNC-Ausgabe-Clients voll) | `esp3d_tx_line_lost(client)` | Flow-Reset, Streams angehalten, Meldung "Lines to CNC not sent: stream stopped" |
| **Einzelne Eingabezeile verworfen** bei wenig Speicher (kein Burst) | `esp3d_rx_isolated_drop_take()` | Zeile verworfen, kein Leeren; Warnung "Low memory: command dropped" (höchstens einmal pro 10 s) |
| **Controller-Session-Reset** — Willkommensbanner nach einem Soft-Reset oder einem Neustart des Controllers | der Firmware-Handler ruft `gcodeHostService.requestControllerSessionReset()` auf | `consumeControllerSessionReset()` verwirft den Host-Zustand; ein laufender Job wird mit einer Meldung abgebrochen |
| **Benutzer: Restart / Recover** (Firmware-Statusbildschirm, kritische Meldung) | `gcodeHostService.resetAll()` | Wartet bis zu 500 ms, bis der Host-Tick idle ist, leert alle Warteschlangen, löscht die Overflow-Flags, **öffnet die Eingabe wieder**, löscht die kritische Meldung. Wird es abgelehnt (Timeout), löst der als Nächstes gesendete Soft-Reset dennoch den Session-Reset-Pfad aus |

Leervorgänge, die aus anderen Tasks aufgerufen werden (`resetAll()`, `purgeByOrigin()`, `purgeByRequestId()`), laufen unter derselben Ausschlussbedingung wie der Host-Tick (`_emergency_stopping` + Warten auf idle). Details: [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) ("Purges from another task") und [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3 "Low-memory admission guard".

---

## Übersicht der Quelldateien

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h/.cpp   ← ESP3DGCodeHostService, dual queues, state machine
├── esp3d_gcode_host_types.h          ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h/.cpp             ← ESP3DXStream, transport orchestrator

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← CNC flow gates (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← Permissive stubs (TARGET_FW_NONE)

main/target/cnc/fluidnc/
└── esp3d_gcode_handler_service.h/.cpp ← FluidNC protocol handler

main/target/cnc/grbl/
└── esp3d_gcode_handler_service.h/.cpp ← GRBL 1.1 protocol handler

main/target/cnc/grblhal/
└── esp3d_gcode_handler_service.h/.cpp ← grblHAL protocol handler

main/target/3dprinter/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← 3D printer flow (ok credit + RX window)

main/target/3dprinter/marlin/
└── esp3d_gcode_handler_service.h/.cpp ← Marlin protocol handler (groundwork)

main/target/none/
└── esp3d_gcode_handler_service.h/.cpp ← Null stub handler (inline methods; the .cpp only defines the global instance)

main/core/esp3d_client.cpp            ← Low-memory admission guard, lost-line / overflow flags
```

## Dokumentation der Kernkomponenten

| Dokument | Thema |
|----------|-------|
| `docs/architecture/gcode_host_architecture.md` | Aufteilung von Kern- und Domänen-Flow, CMake-Einbindung, Testumfang |
| `docs/architecture/gcode_host_streaming_flow.md` | Details zur Zustandsmaschine, Semantik von Pause/Fortsetzen/Abbruch, Flow-Gates |
| `docs/architecture/esp3d_message_priority_system.md` | Nachrichten-Routing: normal vs. hohe Priorität |
| `docs/architecture/connection_management.md` | Lebenszyklus des Transports, Verbindungsstatus |
| `docs/features/feature_resource_matrix.md` | Kompatibilität der Funktionen, WiFi/CNC-Nutzungsmodell |
| `docs/guides/esp32_memory_constraints.md` | Heap, Fragmentierung, Allokationsregeln für Stream-Knoten |
| `docs/guides/esp3d_log_guide.md` | `esp3d_log`-Makros, Flow-Instrumentierung |
| `docs/ongoing_reflection/input_overflow_postmortem.md` | Eingabe-Overflow-Fälle A / B, S7 (UART-Ring), S21 (TX-Verlust), Teststatus |

## Verwandte Module

- [none_target](none_target.md)


## Design-Dokumente (Repository)

- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)
