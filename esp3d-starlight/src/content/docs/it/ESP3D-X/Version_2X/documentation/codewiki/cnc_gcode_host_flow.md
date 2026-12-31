---
title: "CNC GCode Host Flow — Modulo di controllo del flusso"
---

# CNC GCode Host Flow — Modulo di controllo del flusso

Il modulo `cnc_gcode_host_flow` è la **porta di controllo del flusso specifica per CNC** per lo streaming di GCode nel firmware della pulsantiera Pibot. Applica quattro guardie concorrenti prima che una riga GCode a priorità normale possa essere trasmessa al controller CNC, tenendo traccia delle righe in volo in un buffer anulare di dimensione fissa ed esponendo la contabilità dei crediti tramite un'interfaccia thread-safe.

**Da leggere prima:**

- [`gcode_host.md`](gcode_host.md) — panoramica dello scheduler centrale; tabella dei livelli; sistema a doppia coda; macchina a stati dello stream
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — perché il livello di flusso è separato dal core a tempo di compilazione; selezione CMake; percorso futuro della stampante 3D; regole di prestazione
- [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — dettagli sulla macchina a stati dell'host; semantica di pausa/abort; ACK/timeout/keepalive; prevenzione del livelock gate-yield

---

## Cosa fa questo modulo

`main/target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp` implementa l'interfaccia di controllo del flusso richiesta dal core [gcode_host](gcode_host.md) per tutte le famiglie di firmware CNC (FluidNC, grblHAL, GRBL). Esso:

- Tiene traccia del numero di righe inviate ma non ancora confermate (credito `ok`) in `s_pending_ok`.
- Tiene traccia del totale in byte sulla linea di tutte le righe in volo in un anello di dimensione fissa (`s_inflight_bytes`), indipendentemente dalla freschezza di `|Bf:|`.
- Passa ogni riga GCode in uscita attraverso quattro condizioni tramite `gcodeHostFlowCanSendLine()`.
- Aggiorna la contabilità all'invio (`gcodeHostFlowOnLineSent`), all'ack positivo (`gcodeHostFlowOnAck`) e all'ack negativo (`gcodeHostFlowOnNack`).
- Fornisce un percorso di reset sicuro multi-task (`gcodeHostFlowReset`) per lo svuotamento e l'arresto di emergenza.

Il traffico urgente / in tempo reale (`ESP3DMessagePriority::high`) **non** chiama mai questo modulo: passa direttamente attraverso `_forwardUrgent()`. Vedi [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md).

---

## Posizionamento nell'architettura

```mermaid
graph TD
    subgraph "Selezione in fase di compilazione - CMake"
        CNC["<b>target/cnc/modules/gcode_host/</b><br/>esp3d_gcode_host_flow.cpp<br/>← questo modulo"]
        NONE["target/none/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub permissivi)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub - Marlin futuro ⬜)"]
    end

    subgraph "Core GCode Host (condiviso)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/<br/>esp3d_gcode_host_service.cpp"]
    end

    subgraph "Handler del firmware CNC"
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
    CNC -. "stessa interfaccia" .-> GRBLHAL
    CNC -. "stessa interfaccia" .-> GRBL
```

CMake collega **esattamente una** implementazione del flow per build (`cmake/features.cmake`):

```text
TARGET_FW_GRBL / GRBLHAL / FLUIDNC  →  target/cnc/modules/gcode_host/
TARGET_FW_MARLIN / REPETIER / …     →  target/3dprinter/modules/gcode_host/   (stub)
TARGET_FW_NONE                      →  target/none/modules/gcode_host/         (stubs)
```

Non esiste polimorfismo a runtime. Percorso di inclusione: `-I main/target/<family>/modules/gcode_host`.

---

## Stato interno

Tutto lo stato è statico e protetto da un unico mutex foglia:

| Variabile | Tipo | Descrizione |
|---|---|---|
| `s_pending_ok` | `uint8_t` | Righe inviate per cui `hasAck()` è true, meno `ok`/`error:` ricevuti. Limitato a 255. |
| `s_inflight_len[kInFlightRingSize]` | `uint16_t[8]` | Buffer a anello fisso: lunghezza in byte sul wire per ogni riga in volo. |
| `s_inflight_head` | `uint8_t` | Indice della voce più vecchia nell'anello. |
| `s_inflight_count` | `uint8_t` | Numero di voci valide nell'anello. |
| `s_inflight_bytes` | `uint16_t` | Somma progressiva dei byte sul wire per tutte le righe in volo. |
| `s_last_block_log_ms` | `uint32_t` | Timestamp per limitare l'output del log `Flow block`. |
| `s_flow_mutex` | `pthread_mutex_t` | Mutex foglia — mentre è detenuto non viene acquisito alcun altro lock del progetto. |

**Costanti principali:**

| Costante | Valore | Scopo |
|---|---|---|
| `kPlannerBlocksThreshold` | `5` | Planner considerato pieno a questo numero di blocchi liberi o inferiore. Stesso valore di `jog_screen.cpp`. |
| `kFlowBlockLogIntervalMs` | `500 ms` | Intervallo minimo tra i messaggi di log `Flow block` ripetuti (impedisce il flood della UART con retry da 10 ms). |
| `kInFlightRingSize` | `8` | Capacità dell'anello. Deve superare in modo rigoroso il `getStreamMaxInFlight()` di qualsiasi firmware (attualmente 4). |

---

## Le quattro porte del flow

`gcodeHostFlowCanSendLine()` verifica quattro condizioni in sequenza. Tutte devono essere superate:

```mermaid
flowchart TD
    A([gcodeHostFlowCanSendLine\nline_len]) --> B{pending_ok ≥\nmax_in_flight?}
    B -- Sì --> BLOCK1["Blocco: 'limite in-flight'\nlog_flow_block() limitato"]
    B -- No  --> C{planner_blocks_free ≤\nkPlannerBlocksThreshold?}
    C -- Sì --> BLOCK2["Blocco: 'planner pieno'\nlog_flow_block() limitato"]
    C -- No  --> D{"inflight_bytes + wire_len\n> rx_buffer_size?\n(solo se rx_capacity > 0)"}
    D -- Sì --> BLOCK3["Blocco: 'finestra rx'\nlog_flow_block() limitato"]
    D -- No  --> E{"wire_len > rx_bytes_free?\n(solo se rx_free > 0)"}
    E -- Sì --> BLOCK4["Blocco: 'byte rx'\nlog_flow_block() limitato"]
    E -- No  --> OK(["return true\n- invio consentito"])

    BLOCK1 --> RET(["return false"])
    BLOCK2 --> RET
    BLOCK3 --> RET
    BLOCK4 --> RET
```

| Gate | Origine | Valori del firmware |
|---|---|---|
| **credito `ok`** | `s_pending_ok` vs `esp3dGcodeHandler.getStreamMaxInFlight()` | FluidNC / grblHAL: 4 |
| **Blocchi del planner** | `esp3dGcodeHandler.getStreamPlannerBlocksFree()` — cache intera aggiornata dal campo `\|Bf:blocks\|` in `processStatus()` | gate inattivo fino al primo report |
| **Finestra RX (rigida)** | `s_inflight_bytes + wire_len` vs `getStreamRxBufferSize()` | grblHAL: 1024 B, FluidNC: 256 B. Non dipende dalla freschezza di `\|Bf:\|`. |
| **Istantanea dei byte RX** | `wire_len` vs `getStreamRxBytesFree()` — dall'ultimo campo `\|Bf:bytes\|` | gate inattivo fino al primo report di stato |

Quando è bloccato, `gcodeHostFlowCanSendLine()` restituisce `false` e l'host salva la riga in sospeso per-stream (`_flow_pending_line` / `_flow_pending_cursor`), poi cede il controllo a `ready_to_read_cursor`: così gli script in coda (ad esempio il poller `?` di GRBL che aggiorna `|Bf:|`) possono essere eseguiti e riaprire il gate. Vedi [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) §"Flow-gate yield".

---

## API pubblica

Tutte le funzioni sono dichiarate in `esp3d_gcode_host_flow.h` (percorso di inclusione da CMake). Sono chiamate dal task host GCode, tranne `gcodeHostFlowReset()`, che è chiamata anche dai percorsi di purge/emergency su task arbitrari.

### `gcodeHostFlowReset()`

Azzera atomicamente `s_pending_ok`, svuota l'anello in volo e resetta `s_inflight_bytes`. Thread-safe su qualsiasi task. Previene le race "credito fantasma / superamento della finestra RX" tra il task host e i percorsi di purge/emergency.

**Chiamata da:** avvio dello stream, abort, `_clearAllStreams`, percorso di errore di timeout.

---

### `gcodeHostFlowPendingOk()`

Restituisce `s_pending_ok` sotto lock. L'host lo usa per decidere se entrare in `wait_for_ack`.

---

### `gcodeHostFlowAtInFlightCap()`

Restituisce `true` quando `s_pending_ok >= getStreamMaxInFlight()`. Chiamata dall'host dopo un invio riuscito per decidere se entrare in `wait_for_ack` (saturazione) o concatenare direttamente la riga successiva.

---

### `gcodeHostFlowOnLineSent(cmd)`

Chiamata subito dopo che una riga è stata inviata al transport. Se `hasAck(cmd)` è `true` (non è un comando realtime), incrementa `s_pending_ok` e inserisce la lunghezza in byte sul wire (`strlen(cmd)`, che include già il `'\n'` aggiunto dall'host) nell'anello in volo.

I comandi realtime (`?`, `!`, `~`, `0x18`, …) restituiscono `false` da `hasAck()` e non consumano un credito.

---

### `gcodeHostFlowOnAck()`

Chiamata alla ricezione di `ok`. Decrementa `s_pending_ok` (minimo 0), estrae l'elemento più vecchio dell'anello e riduce `s_inflight_bytes`.

---

### `gcodeHostFlowOnNack()`

Chiamata alla ricezione di `error:N`. Stessa contabilità dei crediti di `gcodeHostFlowOnAck()`: `error:N` è il **riscontro negativo di esattamente una riga** e rilascia un credito. L'abort dello stream (fermare il job, iniettare lo script di stop) è responsabilità dell'host.

---

### `gcodeHostFlowOnError()` *(linkage interno)*

Chiama `gcodeHostFlowReset()`. Invocata dal host in caso di timeout o di rilevazione della perdita del collegamento.

---

## Modello di sicurezza dei thread

```mermaid
graph LR
    HT["Task host GCode\n(Core 0)"]
    PT["Percorso di purga / emergenza\n(qualsiasi task)"]
    MU["s_flow_mutex\n(mutex foglia pthread)"]

    HT -- "CanSendLine\nOnLineSent\nOnAck · OnNack\nAtInFlightCap\nPendingOk" --> MU
    PT -- "Reset" --> MU
```

`s_flow_mutex` è un **mutex foglia**: quando viene acquisito non è tenuto alcun altro lock del progetto. L'unica attività eseguita sotto il lock è aritmetica tra numeri interi, una lettura di `millis()` e chiamate di log — nessuna allocazione, nessun I/O, nessuna API FreeRTOS.

Il mutex previene la race §2.15: un `gcodeHostFlowReset()` che arriva da un percorso di purge a metà ack sul task host altrimenti decrementerebbe un contatore già azzerato o lascerebbe `s_inflight_bytes` incoerente con `s_pending_ok`.

---

## Flusso dei dati — ciclo di vita della riga

```mermaid
sequenceDiagram
    participant HOST as Host del task GCode
    participant FLOW as cnc_gcode_host_flow
    participant HANDLER as esp3dGcodeHandler
    participant CNC as Controller CNC

    HOST->>FLOW: gcodeHostFlowCanSendLine(len)
    FLOW->>HANDLER: getStreamMaxInFlight()
    FLOW->>HANDLER: getStreamPlannerBlocksFree()
    FLOW->>HANDLER: getStreamRxBufferSize()
    FLOW->>HANDLER: getStreamRxBytesFree()
    FLOW-->>HOST: true / false

    alt Cancello aperto - invio consentito
        HOST->>CNC: invio di cmd\n (tramite transport)
        HOST->>FLOW: gcodeHostFlowOnLineSent(cmd)
        FLOW->>HANDLER: hasAck(cmd)
        alt hasAck == true (riga normale)
            FLOW->>FLOW: s_pending_ok++\ninflight_push(strlen(cmd))
        end
        HOST->>FLOW: gcodeHostFlowAtInFlightCap()
        FLOW-->>HOST: Entrare in wait_for_ack?

        CNC-->>HOST: "ok" o "error:N"
        alt ok
            HOST->>FLOW: gcodeHostFlowOnAck()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
        else error:N
            HOST->>FLOW: gcodeHostFlowOnNack()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
            note over HOST: l'host imposta lo stream in stato di errore
        end
    else Cancello chiuso - yield
        HOST->>HOST: salvataggio in _flow_pending_line\nyield → ready_to_read_cursor
    end
```

---

## Interni del ring buffer in-flight

Il ring registra la lunghezza in byte sul filo di ogni riga non confermata, così che il gate rigido della finestra RX non dipenda da report `|Bf:|` obsoleti.

```
Slots:  [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
               ^head               ^(head+count-1) % 8
               (oldest)            (newest)
```

- **`inflight_push(wire_len)`** — accoda in `(head + count) % kInFlightRingSize`. L'overflow del ring (non dovrebbe mai verificarsi: il ring è più grande di `max_in_flight`) viene registrato con `esp3d_log_e` e lo slot viene saltato invece di corrompere silenziosamente `s_inflight_bytes`.
- **`inflight_pop()`** — rimuove da `head`, fa avanzare `head`, sottrae la lunghezza liberata da `s_inflight_bytes`. Nessuna operazione (no-op) silenziosa se il ring è vuoto.
- Entrambi gli helper sono `static` (interni al file) e devono essere chiamati sotto `s_flow_mutex`.

---

## Interazione del gate con la macchina a stati dell'host

Il modulo flow non guida la macchina a stati; è un gate puro chiamato in due punti fissi di `send_gcode_command` (percorso TX) e `_parseResponse` (percorso RX).

```mermaid
stateDiagram-v2
    ready_to_read_cursor --> read_cursor
    read_cursor --> send_gcode_command : Riga di G-code letta

    send_gcode_command --> wait_for_ack : AtInFlightCap() == true\noppure single_command attende sempre
    send_gcode_command --> ready_to_read_cursor : cancello aperto, crediti disponibili

    state send_gcode_command {
        [*] --> check_gate : CanSendLine(len)
        check_gate --> transmit : cancello aperto
        check_gate --> yield_pending : cancello chiuso
        transmit --> on_sent : OnLineSent(cmd)
        yield_pending --> [*] : salva _flow_pending_line\nritorna a ready_to_read_cursor
    }

    wait_for_ack --> ready_to_read_cursor : OnAck() / OnNack()
    wait_for_ack --> error : timeout → OnError() → Reset()
```

Il ramo `yield_pending` è il meccanismo di prevenzione del livelock. Senza di esso, lo stato non interrompibile `send_gcode_command` si bloccherebbe per sempre quando il planner è pieno — lo script di polling dello stato `?` che aggiornerebbe `|Bf:|` non può mai essere eseguito mentre la macchina a stati è bloccata lì.

---

## Relazione con lo stub del target `none`

`main/target/none/modules/gcode_host/esp3d_gcode_host_flow.cpp` fornisce no-op vuote per tutte le funzioni pubbliche. `gcodeHostFlowReset()` ha un corpo vuoto. L'`hasAck()` dell'handler `none` restituisce `true` incondizionatamente, quindi tutte le trasmissioni riescono senza alcun tracciamento dei crediti. Selezionato per `TARGET_FW_NONE` (configurazioni headless / CI per i test di build).

---

## Convenzione di logging

Tutte le chiamate di log usano `esp3d_log` (verbose standard, sempre compilato). I log restano visibili nelle normali sessioni `idf.py monitor` durante il bring-up.

| Tag di log | Frequenza | Contenuto |
|---|---|---|
| `Flow sent` | Ogni riga trasmessa | `pending`, `bf`, `rx`, `inflight_bytes`, flag `ack` |
| `Flow ack` | Ogni `ok` ricevuto | `pending`, `bf`, `rx`, `inflight_bytes` |
| `Flow nack` | Ogni `error:N` ricevuto | `pending`, `inflight_bytes` |
| `Flow block` | Limitata — max 1 ogni 500 ms | Stringa del motivo, lunghezza della riga, tutti i contatori |
| `Flow reset` | Al reset quando `pending_ok > 0` | Valore precedente di `pending_ok` |
| `Flow error` | Su `gcodeHostFlowOnError()` | Stringa fissa |

Per silenziare i log del flow una volta convalidato lo streaming, rinomina `esp3d_log(` → `esp3d_log_d(` solo all'interno di `esp3d_gcode_host_flow.cpp`. Vedi [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md).

---

## Vincoli di prestazioni

- **Nessuna allocazione heap** per riga. Tutto lo stato è statico (array circolare + interi semplici).
- **Nessun parsing di stringhe** all'interno di `gcodeHostFlowCanSendLine()`. L'handler mantiene cache di interi (`_stream_planner_blocks`, `_stream_rx_bytes`) aggiornate da `processStatus()`.
- Costo del gate per riga: un `pthread_mutex_lock` + quattro confronti tra interi + un `pthread_mutex_unlock`. Trascurabile rispetto al tick dell'host da 10 ms e alla latenza di I/O del trasporto.
- `kInFlightRingSize` (8) deve rimanere strettamente maggiore di `getStreamMaxInFlight()` del firmware (attualmente 4). Se `max_in_flight` viene aumentato, aumenta di conseguenza la dimensione dell'anello.
- I metodi virtuali, `std::function` e l'allocazione heap per riga sono vietati in questo modulo — vedi `gcode_host_architecture.md` §"Performance rules".

---

## Vedi anche

| Documento | Relazione |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Modulo gcode_host completo: scheduler, sistema di code, strutture dati dello stream, macchina a stati |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Tabella dei livelli, selezione CMake, futuro della stampante 3D, regole di prestazioni |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Dettagli sulla macchina a stati, ACK/timeout/keepalive, correzione del livelock del gate-yield, riavvolgimento del cursore alla ripresa |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | Handler FluidNC — `processStatus()`, `hasAck()`, `getStreamMaxInFlight()`, cache del buffer |
| [`cnc_grblhal.md`](cnc_grblhal.md) | Handler grblHAL — stessa interfaccia, dimensione del buffer RX diversa (1024 B) |
| [`cnc_grbl.md`](cnc_grbl.md) | Handler GRBL |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Bypass urgente (`_forwardUrgent`) — perché il traffico ad alta priorità non chiama mai le funzioni del flow |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del trasporto; come `gcodeHostFlowReset()` si inserisce nel recupero dalla perdita di connessione |
