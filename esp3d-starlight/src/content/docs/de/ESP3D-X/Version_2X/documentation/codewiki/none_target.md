---
title: "None Target — Null-CNC-Firmware-Stub"
---

# None Target — Null-CNC-Firmware-Stub

Das Modul `none_target` ist das **Null-Firmware-Ziel** für die Schicht [CNC-Firmware-Integration](CNC_Firmware_Integration.md). Es stellt compilersichere Stub-Implementierungen ohne Funktion für jede Schnittstelle bereit, die der [GCode-Host-Service](gcode_host.md) und seine Flow-Control-Schicht benötigen, sodass die Firmware gebaut und ausgeführt werden kann, ohne dass ein aktives CNC-Firmware-Backend vorhanden ist (kein FluidNC, Grbl oder GrblHAL).

**Zuerst lesen:**

- [`gcode_host.md`](gcode_host.md) — zentraler Scheduler; wie der Host-Task in Handler- und Flow-Hooks aufruft
- [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) — die echte Flow-Control-Implementierung, die dieses Modul zur Linkzeit ersetzt
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — Schichtentabelle; CMake-Target-Auswahl; warum die Aufteilung zur Linkzeit und nicht zur Laufzeit erfolgt

---

## Was dieses Modul tut

`none_target` erfüllt die beiden Schnittstellen zur Linkzeit, die jeder Firmware-Build bereitstellen muss:

1. **`ESP3DGCodeHandlerService`** — das Handler-Singleton, das der Host-Task für die Kommandoklassifizierung, die ACK-Erkennung, Startzeichenfolgen und den Lebenszyklus der Firmware-Sitzung aufruft.
2. **Funktionen `gcodeHostFlow*`** — die Flow-Gate-Hooks, die der Host-Task bei jedem Senden, ACK, NACK und Reset aufruft.

Alle Implementierungen sind reine No-ops oder liefern sichere Konstanten. Es wird kein Transport geöffnet, kein GCode gesendet und keine Firmware-Antwort ausgewertet.

---

## Einordnung in die Architektur

```mermaid
graph TD
    subgraph "Auswahl zur Buildzeit - CMake"
        CNC["target/cnc/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(echter Flow: OK-Credit + Planner-/RX-Gates)"]
        NONE["<b>target/none/modules/gcode_host/</b><br/><b>esp3d_gcode_host_flow.cpp</b><br/>(tolerante Stubs ← dieses Modul)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(Stub - Marlin in Zukunft ⬜)"]
    end

    subgraph "Handler-Auswahl - CMake"
        H_CNC["target/cnc/{fluidnc|grbl|grblhal}/<br/>esp3d_gcode_handler_service.h/.cpp"]
        H_NONE["<b>target/none/</b><br/><b>esp3d_gcode_handler_service.h</b><br/>(Inline-Stub ← dieses Modul)"]
    end

    subgraph "Kern-GCode-Host (gemeinsam)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/"]
    end

    HOST -- "gcodeHostFlow*()" --> NONE
    HOST -- "esp3dGcodeHandler.*" --> H_NONE
```

CMake bindet **genau eine** Flow-Implementierung und **genau einen** Handler pro Build ein:

```
TARGET_FW_NONE  →  target/none/modules/gcode_host/   (flow stubs)
                   target/none/                        (handler stub)

TARGET_FW_GRBL / GRBLHAL / FLUIDNC
                →  target/cnc/modules/gcode_host/     (real flow)
                   target/cnc/{grbl|grblhal|fluidnc}/  (real handler)
```

---

## Quelldateien

```
main/target/none/
├── esp3d_gcode_handler_service.h          ← stub handler class + enums (header-only)
└── modules/gcode_host/
    └── esp3d_gcode_host_flow.cpp          ← no-op flow-control functions
```

---

## `esp3d_gcode_handler_service.h` — Handler-Stub

### Enums

Beide Enums sind hier deklariert und müssen auch in jedem echten Handler-Header vorhanden sein, damit Aufrufstellen unabhängig vom ausgewählten Ziel identisch kompiliert werden.

#### `FW_GCodeCommand`

```cpp
enum class FW_GCodeCommand : uint8_t {
  reset_stream_numbering = 0,
};
```

Identifiziert Firmware-eigene injizierte Kommandos. `getFwCommandString()` gibt `""` für jeden Wert im None-Target zurück.

#### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
  unknown  = -1,
  normal   =  0,
  realtime =  1
};
```

Klassifiziert eine GCode-Zeile als in der Warteschlange oder als Echtzeit-Kommando. Das None-Target behandelt jedes Kommando als `unknown` und leitet keinen Echtzeitverkehr weiter.

---

### `ESP3DGCodeHandlerService`

Eine `final`-Klasse ohne Member-Zustand. Jede Methode ist inline im Header definiert. Eine globale Instanz wird auf Dateiebene deklariert:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

#### Lebenszyklus-Methoden

| Methode | Rückgabe | Verhalten |
|---|---|---|
| `begin()` | `true` | Meldet immer Erfolg; keine echte Initialisierung. |
| `handle()` | — | No-op; wird regelmäßig vom Host-Task aufgerufen. |
| `end()` | — | No-op; wird beim Herunterfahren aufgerufen. |
| `started()` | `false` | Signalisiert, dass keine Firmware-Sitzung aktiv ist. Der Host-Task verwendet dies, um die Active-Streaming-Schleife zu überspringen. |

#### Kommandoklassifizierung

| Methode | Rückgabe | Verhalten |
|---|---|---|
| `getType(const char *)` | `ESP3DDataType::unknown` | Kein Parsing; jede Zeile wird nicht ausgewertet. |
| `isRealTimeCommand(const char *)` *(statisch)* | `false` | Keine Echtzeit-Kommandos erkannt. |
| `hasMultiLineReport(const char *)` | `false` | Keine mehrzeiligen Antworten erwartet. |
| `processCommand(const char *)` | `false` | Kommando wird stillschweigend verworfen. |

#### ACK-/Flow-Control-Abfragen

Diese werden vom Host-Task und von der Flow-Control-Schicht aufgerufen. Die Werte des None-Targets sind so gewählt, dass der Host nie in einen Deadlock gerät, während er auf Ereignisse wartet, die nie eintreten werden.

| Methode | Rückgabe | Warum dieser Wert |
|---|---|---|
| `isAckNeeded()` | `false` | Kein ausstehendes ACK → der Host betritt nie `wait_for_ack`. |
| `hasAck(const char *)` | `true` | Jede empfangene Zeile wird als implizites ACK behandelt; kein Credit wird unbegrenzt vorgehalten. |
| `getLineResend()` | `0` | Es wird nie das erneute Senden einer Zeile angefordert. |
| `getStreamMaxInFlight() const` | `1` | Konservatives Fenster; hält die Flow-Schleife des Hosts trivial korrekt, falls sie überhaupt aufgerufen wird. |
| `canAcceptStreamLine(size_t) const` | `true` | Immer bereit; kein Rückstau im Transport. |

#### Kommunikation

| Methode | Rückgabe | Verhalten |
|---|---|---|
| `sendGcode(const char *, ...)` | `false` | GCode wird stillschweigend verworfen; kein Transport angehängt. |
| `forwardToScreen(const char *)` | `false` | Nichts weiterzuleiten; es kommen keine Firmware-Antworten an. |
| `getLastError()` | `""` | Kein Fehlerzustand wird verfolgt. |

#### Start und Diagnose

| Methode | Rückgabe | Verhalten |
|---|---|---|
| `getInitCommand()` | `""` | Keine firmware-spezifische Initialisierungszeichenfolge. |
| `sendStartupCommands()` | `false` | Keine Kommandos gesendet. |
| `resetStartupCommandsSent()` | — | No-op. |
| `sendPingCommand()` | `false` | Kein Keepalive gesendet. |
| `updateReportingInterval(uint32_t)` | `false` | Kein Reporting konfiguriert. |
| `getFwCommandString(FW_GCodeCommand)` | `""` | Keine Firmware-Kommandozeichenfolgen definiert. |

---

## `esp3d_gcode_host_flow.cpp` — Flow-Control-Stubs

Stellt die No-op-Implementierungen der in `esp3d_gcode_host_flow.h` deklarierten Flow-Gate-Hook-Funktionen bereit. Das Modul [cnc_gcode_host_flow](cnc_gcode_host_flow.md) liefert die echten Implementierungen für CNC-Builds; das None-Target ersetzt sie zur Linkzeit.

### Funktionen

| Funktion | Gibt zurück | Verhalten gegenüber der echten Implementierung |
|---|---|---|
| `gcodeHostFlowReset()` | — | No-op. Echt: setzt `pending_ok` atomar auf null, leert den In-Flight-Ring und setzt `inflight_bytes` zurück. |
| `gcodeHostFlowCanSendLine(size_t line_len)` | `true` | Erlaubt das Senden immer; `line_len` wird ignoriert. Echt: prüft vier gleichzeitige Gates (OK-Credit, Planner-Blöcke, RX-Fenster, RX-Byte-Snapshot). |
| `gcodeHostFlowOnLineSent(const char *cmd)` | — | No-op; `cmd` wird verworfen. Echt: erhöht `pending_ok` und legt die Byte-Länge auf der Leitung in den In-Flight-Ring, wenn `hasAck(cmd)` true ist. |
| `gcodeHostFlowOnAck()` | — | No-op. Echt: verringert `pending_ok`, entfernt den ältesten Ringeintrag und reduziert `inflight_bytes`. |
| `gcodeHostFlowOnNack()` | — | No-op. Echt: dieselbe Buchführung wie `OnAck`; `error:N` gibt einen Credit frei. |
| `gcodeHostFlowOnError()` | — | No-op. Echt: ruft `gcodeHostFlowReset()` auf. |
| `gcodeHostFlowAtInFlightCap()` | `false` | Meldet das Fenster als immer offen. Echt: gibt `true` zurück, wenn `pending_ok >= getStreamMaxInFlight()`. |
| `gcodeHostFlowPendingOk()` | `0` | Keine In-Flight-Zeilen werden verfolgt. Echt: gibt `s_pending_ok` unter Mutex zurück; der Host entscheidet damit, ob `wait_for_ack` betreten wird. |

> **Hinweis:** `gcodeHostFlowReset()` ist in diesem None-Target-Stub vorhanden. Die Funktion wird auch in der echten [cnc_gcode_host_flow](cnc_gcode_host_flow.md) aufgerufen, ist dort aber als interner Reset aufgeführt, der durch `gcodeHostFlowOnError()` ausgelöst wird — sowohl der None-Stub als auch die echte Implementierung teilen dieselbe öffentliche Deklaration in `esp3d_gcode_host_flow.h`.

---

## Konservative Standardwerte — Begründung

Die Rückgabewerte des Stubs sind so gewählt, dass der [GCode-Host-Task](gcode_host.md) unabhängig davon, wie oft er tickt, in einem sicheren Leerlaufzustand bleibt:

| Stub-Wert | Wirkung |
|---|---|
| `started()` → `false` | Der Host überspringt die Active-Streaming-Schleife vollständig. |
| `gcodeHostFlowCanSendLine()` → `true` | Kein Deadlock, falls der Host doch iteriert; keine gespeicherte wartende Zeile, kein Livelock. |
| `gcodeHostFlowAtInFlightCap()` → `false` | Der Host betritt nach einem No-op-Senden nie `wait_for_ack`. |
| `hasAck()` → `true`, `gcodeHostFlowPendingOk()` → `0` | Es wird keine Zeile erneut gesendet und keine Zeile festgehalten, während auf ein ACK gewartet wird, das nie eintrifft. |
| `isAckNeeded()` → `false` | Konsistente redundante Absicherung auf Host-Ebene. |
| `getStreamMaxInFlight()` → `1` | Erfüllt trivial jede Prüfung `pending_ok < max_in_flight`. |

---

## Speicherbedarf

Alle Methoden von `ESP3DGCodeHandlerService` sind im Header `inline`; für die Klasse selbst wird keine Translation Unit erzeugt. `esp3d_gcode_host_flow.cpp` kompiliert zu acht trivialen Funktionen, von denen sich mehrere auf eine einzige `ret`-Anweisung reduzieren.

Keine dynamische Speicherallokierung, keine FreeRTOS-Objekte, kein Mutex, kein statischer Zustand. Das None-Target erhöht den Codeumfang des Firmware-Images nur minimal.

---

## Siehe auch

| Dokument | Beziehung |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Vollständiges gcode_host-Modul: Scheduler, zwei Warteschlangen, Zustandsmaschine, Aufruf der Flow-Hooks |
| [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) | Echte Flow-Implementierung — wird für CNC-Targets statt dieser Datei eingebunden; beschreibt alle vier Gates und den In-Flight-Ring |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Schichtentabelle, CMake-Auswahl, Performance-Regeln, zukünftiger 3D-Drucker-Pfad |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Übersicht über das übergeordnete Modul |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | FluidNC-Handler — `processStatus()`, `hasAck()`, Puffer-Cache |
| [`cnc_grblhal.md`](cnc_grblhal.md) | GrblHAL-Handler |
| [`cnc_grbl.md`](cnc_grbl.md) | GRBL-Handler |
