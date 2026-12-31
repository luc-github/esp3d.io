---
title: "None Target — Stub firmware CNC nullo"
---

# None Target — Stub firmware CNC nullo

Il modulo `none_target` è il **target firmware nullo** per il livello [Integrazione firmware CNC](CNC_Firmware_Integration.md). Fornisce implementazioni stub no-op, sicure per la compilazione, di ogni interfaccia richiesta dal [servizio host GCode](gcode_host.md) e dal suo livello di controllo del flusso, consentendo al firmware di essere compilato ed eseguito senza alcun backend firmware CNC attivo (niente FluidNC, Grbl o GrblHAL).

**Leggi prima queste pagine:**

- [`gcode_host.md`](gcode_host.md) — scheduler centrale; come il task host chiama le hook di handler e di flusso
- [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) — l'implementazione reale del controllo del flusso che questo modulo sostituisce al momento del link
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — tabella dei livelli; selezione del target in CMake; perché la suddivisione avviene al momento del link e non a runtime

---

## Cosa fa questo modulo

`none_target` soddisfa le due interfacce a tempo di link che ogni build del firmware deve fornire:

1. **`ESP3DGCodeHandlerService`** — lo singleton dell'handler che il task host chiama per la classificazione dei comandi, il rilevamento degli ACK, le stringhe di avvio e il ciclo di vita della sessione firmware.
2. **funzioni `gcodeHostFlow*`** — le hook dei gate di flusso che il task host chiama a ogni evento di invio, ACK, NACK e reset.

Tutte le implementazioni sono pure no-op o restituiscono costanti sicure. Non viene aperto alcun trasporto, non viene inviato alcun GCode e non viene analizzata alcuna risposta del firmware.

---

## Posizionamento nell'architettura

```mermaid
graph TD
    subgraph "Selezione a tempo di build - CMake"
        CNC["target/cnc/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(flusso reale: crediti ok + gate planner/RX)"]
        NONE["<b>target/none/modules/gcode_host/</b><br/><b>esp3d_gcode_host_flow.cpp</b><br/>(stub permissivi ← questo modulo)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub - Marlin futuro ⬜)"]
    end

    subgraph "Selezione dell'handler - CMake"
        H_CNC["target/cnc/{fluidnc|grbl|grblhal}/<br/>esp3d_gcode_handler_service.h/.cpp"]
        H_NONE["<b>target/none/</b><br/><b>esp3d_gcode_handler_service.h</b><br/>(stub inline ← questo modulo)"]
    end

    subgraph "Core GCode Host (condiviso)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/"]
    end

    HOST -- "gcodeHostFlow*()" --> NONE
    HOST -- "esp3dGcodeHandler.*" --> H_NONE
```

CMake collega **esattamente una** implementazione del flusso e **esattamente un** handler per build:

```
TARGET_FW_NONE  →  target/none/modules/gcode_host/   (flow stubs)
                   target/none/                        (handler stub)

TARGET_FW_GRBL / GRBLHAL / FLUIDNC
                →  target/cnc/modules/gcode_host/     (real flow)
                   target/cnc/{grbl|grblhal|fluidnc}/  (real handler)
```

---

## File sorgente

```
main/target/none/
├── esp3d_gcode_handler_service.h          ← stub handler class + enums (header-only)
└── modules/gcode_host/
    └── esp3d_gcode_host_flow.cpp          ← no-op flow-control functions
```

---

## `esp3d_gcode_handler_service.h` — Stub dell'handler

### Enums

Entrambi gli enum sono dichiarati qui e devono esistere anche in ogni header reale dell'handler, affinché i punti di chiamata compilino in modo identico indipendentemente dal target selezionato.

#### `FW_GCodeCommand`

```cpp
enum class FW_GCodeCommand : uint8_t {
  reset_stream_numbering = 0,
};
```

Identifica i comandi iniettati a livello firmware. `getFwCommandString()` restituisce `""` per ogni valore nel target none.

#### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
  unknown  = -1,
  normal   =  0,
  realtime =  1
};
```

Classifica una riga GCode come in coda o in tempo reale. Il target none tratta ogni comando come `unknown` e non instrada mai traffico in tempo reale.

---

### `ESP3DGCodeHandlerService`

Una classe `final` senza stato membro. Ogni metodo è definito inline nell'header. Un'istanza globale è dichiarata a livello di file:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

#### Metodi del ciclo di vita

| Metodo | Restituisce | Comportamento |
|---|---|---|
| `begin()` | `true` | Segnala sempre il successo; nessuna inizializzazione reale. |
| `handle()` | — | No-op; chiamato periodicamente dal task host. |
| `end()` | — | No-op; chiamato all'arresto. |
| `started()` | `false` | Segnala che nessuna sessione firmware è attiva. Il task host lo usa per saltare il loop di streaming attivo. |

#### Classificazione dei comandi

| Metodo | Restituisce | Comportamento |
|---|---|---|
| `getType(const char *)` | `ESP3DDataType::unknown` | Nessuna analisi; ogni riga è opaca. |
| `isRealTimeCommand(const char *)` *(static)* | `false` | Nessun comando in tempo reale riconosciuto. |
| `hasMultiLineReport(const char *)` | `false` | Nessuna risposta multi-riga prevista. |
| `processCommand(const char *)` | `false` | Il comando viene scartato silenziosamente. |

#### Query ACK / controllo del flusso

Queste vengono chiamate dal task host e dal livello di controllo del flusso. I valori del target none sono scelti in modo che l'host non vada mai in deadlock in attesa di eventi che non arriveranno mai.

| Metodo | Restituisce | Perché questo valore |
|---|---|---|
| `isAckNeeded()` | `false` | Nessun ACK in sospeso → l'host non entra mai in `wait_for_ack`. |
| `hasAck(const char *)` | `true` | Ogni riga ricevuta è trattata come un ACK implicito; nessun credito è mantenuto all'infinito. |
| `getLineResend()` | `0` | Nessun invio di una riga richiesto mai. |
| `getStreamMaxInFlight() const` | `1` | Finestra conservativa; mantiene il loop di flusso dell'host banalmente corretto se venisse chiamato. |
| `canAcceptStreamLine(size_t) const` | `true` | Sempre pronto; nessuna contropressione del trasporto. |

#### Comunicazione

| Metodo | Restituisce | Comportamento |
|---|---|---|
| `sendGcode(const char *, ...)` | `false` | Il GCode viene scartato silenziosamente; nessun trasporto associato. |
| `forwardToScreen(const char *)` | `false` | Niente da inoltrare; non arrivano risposte del firmware. |
| `getLastError()` | `""` | Nessuno stato di errore tracciato. |

#### Avvio e diagnostica

| Metodo | Restituisce | Comportamento |
|---|---|---|
| `getInitCommand()` | `""` | Nessuna stringa di inizializzazione specifica del firmware. |
| `sendStartupCommands()` | `false` | Nessun comando inviato. |
| `resetStartupCommandsSent()` | — | No-op. |
| `sendPingCommand()` | `false` | Nessun keepalive inviato. |
| `updateReportingInterval(uint32_t)` | `false` | Nessuna reportistica configurata. |
| `getFwCommandString(FW_GCodeCommand)` | `""` | Nessuna stringa di comando firmware definita. |

---

## `esp3d_gcode_host_flow.cpp` — Stub del controllo del flusso

Fornisce le implementazioni no-op delle funzioni hook dei gate di flusso dichiarate in `esp3d_gcode_host_flow.h`. Il modulo [cnc_gcode_host_flow](cnc_gcode_host_flow.md) fornisce le implementazioni reali per le build CNC; il target none le sostituisce al momento del link.

### Funzioni

| Funzione | Restituisce | Comportamento rispetto all'implementazione reale |
|---|---|---|
| `gcodeHostFlowReset()` | — | No-op. Reale: azzera atomicamente `pending_ok`, svuota l'anello in-flight, azzera `inflight_bytes`. |
| `gcodeHostFlowCanSendLine(size_t line_len)` | `true` | Permette sempre l'invio; `line_len` ignorato. Reale: controlla quattro gate concorrenti (crediti ok, blocchi del planner, finestra RX, snapshot dei byte RX). |
| `gcodeHostFlowOnLineSent(const char *cmd)` | — | No-op; `cmd` scartato. Reale: incrementa `pending_ok` e inserisce la lunghezza in byte sul filo nell'anello in-flight quando `hasAck(cmd)` è vero. |
| `gcodeHostFlowOnAck()` | — | No-op. Reale: decrementa `pending_ok`, estrae l'entry più vecchia dell'anello, riduce `inflight_bytes`. |
| `gcodeHostFlowOnNack()` | — | No-op. Reale: stessa contabilità di `OnAck`; `error:N` rilascia un credito. |
| `gcodeHostFlowOnError()` | — | No-op. Reale: chiama `gcodeHostFlowReset()`. |
| `gcodeHostFlowAtInFlightCap()` | `false` | Segnala finestra sempre aperta. Reale: restituisce `true` quando `pending_ok >= getStreamMaxInFlight()`. |
| `gcodeHostFlowPendingOk()` | `0` | Nessuna riga in-flight tracciata. Reale: restituisce `s_pending_ok` sotto mutex; l'host lo usa per decidere se entrare in `wait_for_ack`. |

> **Nota:** `gcodeHostFlowReset()` è presente in questo stub del target none. La funzione è chiamata anche nel reale [cnc_gcode_host_flow](cnc_gcode_host_flow.md), ma lì è elencata come reset interno attivato da `gcodeHostFlowOnError()` — sia lo stub none sia l'implementazione reale condividono la stessa dichiarazione pubblica in `esp3d_gcode_host_flow.h`.

---

## Valori predefiniti conservativi — motivazione

I valori restituiti dallo stub sono scelti per mantenere il [task host GCode](gcode_host.md) in uno stato di inattività sicuro, indipendentemente da quante volte esegue il suo tick:

| Valore dello stub | Effetto |
|---|---|
| `started()` → `false` | L'host salta completamente il loop di streaming attivo. |
| `gcodeHostFlowCanSendLine()` → `true` | Nessun deadlock se l'host esegue l'iterazione; nessuna riga in sospeso salvata, nessun livelock. |
| `gcodeHostFlowAtInFlightCap()` → `false` | L'host non entra mai in `wait_for_ack` dopo un invio no-op. |
| `hasAck()` → `true`, `gcodeHostFlowPendingOk()` → `0` | Nessuna riga viene mai ritentata o trattenuta in attesa di un ACK che non arriverà mai. |
| `isAckNeeded()` → `false` | Guardia ridondante coerente a livello di host. |
| `getStreamMaxInFlight()` → `1` | Soddisfa banalmente qualsiasi controllo `pending_ok < max_in_flight`. |

---

## Impronta di memoria

Tutti i metodi di `ESP3DGCodeHandlerService` sono `inline` nell'header; non viene generata alcuna unità di traduzione per la classe stessa. `esp3d_gcode_host_flow.cpp` viene compilato in otto funzioni banali, alcune delle quali si riducono a una singola istruzione `ret`.

Nessuna allocazione dinamica, nessun oggetto FreeRTOS, nessun mutex, nessuno stato statico. Il target none aggiunge una dimensione di codice trascurabile all'immagine del firmware.

---

## Vedi anche

| Documento | Relazione |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Modulo gcode_host completo: scheduler, code doppie, macchina a stati, come vengono chiamate le hook di flusso |
| [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) | Implementazione reale del flusso — linkata al posto di questo file per i target CNC; descrive tutti e quattro i gate e l'anello in-flight |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Tabella dei livelli, selezione CMake, regole di performance, percorso futuro per la stampante 3D |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Panoramica del modulo principale |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | Handler FluidNC — `processStatus()`, `hasAck()`, cache del buffer |
| [`cnc_grblhal.md`](cnc_grblhal.md) | Handler GrblHAL |
| [`cnc_grbl.md`](cnc_grbl.md) | Handler GRBL |
