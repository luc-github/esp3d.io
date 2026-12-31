---
title: "Integrazione del firmware CNC"
---

# Integrazione del firmware CNC

## Scopo

Il modulo `CNC_Firmware_Integration` è il **ponte bidirezionale tra il firmware della pulsantiera e il controller CNC collegato**. Si occupa di:

- Programmare, dosare e confermare ogni comando G-code o ESP in uscita tramite una coda a priorità e un motore di streaming FreeRTOS (`ESP3DGCodeHostService`).
- Analizzare le risposte del protocollo del firmware (rapporti di stato, conferme `ok`/`error`, elenchi di file, stato del parser) e pubblicare i valori decodificati nello store osservabile `ESP3DValues` in modo che l'interfaccia reagisca in tempo reale.
- Applicare le porte di flow control prima di ogni riga trasmessa, per evitare di saturare il buffer RX e la coda del planner del controller.
- Gestire il ciclo di vita della sessione specifico della famiglia di firmware (sequenze di avvio, negoziazione dei token MPG, polling dello stato).

Il modulo è **compilato una volta per ogni firmware di destinazione**. CMake seleziona esattamente un gestore del firmware e un'implementazione del flow control in fase di build: non c'è alcun overhead da polimorfismo a runtime.

Lo stesso core (`ESP3DGCodeHostService`, `ESP3DXStream`) serve anche il **dominio della stampante 3D**: un gestore Marlin e un livello di flow control per stampanti 3D esistono come base di lavoro (`main/target/3dprinter/`). Repetier e Smoothieware sono solo segnaposto (`description.txt`, nessun codice).

---

## Panoramica dell'architettura

### Posizione del modulo nello stack del firmware

```mermaid
graph TD
    subgraph Producers["Produttori di comandi"]
        UI["UI Screens\njog / status / macros / probe"]
        CMD["ESP3DCommands\nESP700 / ESP701"]
        HTTP["HTTP / WebSocket\nhandlers"]
        MACRO["Macro Manager\nSD / Flash scripts"]
    end

    subgraph CNC_Firmware_Integration["Integrazione del firmware CNC"]
        XS["ESP3DXStream\nTransport orchestrator"]
        GHS["ESP3DGCodeHostService\nScheduler · State machine · File I/O"]
        FLOW["gcodeHostFlow*\nFlow control gates"]
        HANDLER["ESP3DGCodeHandlerService\nFirmware protocol handler"]
    end

    subgraph Transports["Trasporti di uscita - uno attivo"]
        SER["UART seriale"]
        USB["Seriale USB"]
        BT["BT SPP / BLE"]
        SOCK["Socket / WebSocket"]
    end

    subgraph Values["Core - ESP3DValues"]
        EV["esp3dXValues\nObservable state store"]
    end

    UI & CMD & HTTP & MACRO -->|elabora msg| GHS
    XS --> GHS
    XS --> Transports
    GHS <-->|gcodeHostFlow*| FLOW
    GHS <-->|classifica RX / invia| HANDLER
    HANDLER -->|set_value| EV
    EV -->|sottoscrizioni| UI
    GHS -->|smistamento| Transports
    Transports <-->|byte| CNC["Firmware CNC\nFluidNC / grblHAL / GRBL"]
```

### Selezione del livello in fase di build

```mermaid
graph LR
    subgraph Core["Core - condiviso tra tutti i target"]
        GHS2["ESP3DGCodeHostService\nmain/modules/gcode_host/"]
        XS2["ESP3DXStream\nmain/modules/gcode_host/"]
    end

    subgraph Flow["Livello flow - uno compilato per build"]
        CNC_F["Flow CNC\ntarget/cnc/modules/gcode_host/\nok credit + planner + RX gates"]
        PRN_F["Flow stampante 3D\ntarget/3dprinter/modules/gcode_host/\nok credit + RX window"]
        NONE_F["Flow None\ntarget/none/modules/gcode_host/\nStub permissivi"]
    end

    subgraph Handler["Handler - uno compilato per build"]
        FNC["cnc_fluidnc\ntarget/cnc/fluidnc/"]
        GBH["cnc_grblhal\ntarget/cnc/grblhal/"]
        GBL["cnc_grbl\ntarget/cnc/grbl/"]
        MRL["marlin (preparazione)\ntarget/3dprinter/marlin/"]
        NONE_H["none_target\ntarget/none/"]
    end

    GHS2 -->|gcodeHostFlow*| Flow
    GHS2 -->|esp3dGcodeHandler.*| Handler
```

---

## Sistema a doppia coda

Il servizio host mantiene due code di stream indipendenti, elaborate a ogni tick di 10 ms:

```mermaid
graph TB
    subgraph Scripts["_scripts - coda immediata / prioritaria"]
        S1["single_command"]
        S2["multiple_commands"]
        S3["fs_script / sd_script"]
    end

    subgraph Streams["_streams - coda di job di file a lunga esecuzione"]
        M1["fs_stream - job 1"]
        M2["fs_stream - job 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Stream attivo\n_current_stream_ptr"]

    Scripts -->|"ha la precedenza"| SEL
    Streams -->|"fallback quando _scripts è vuoto"| SEL
    SEL --> ACT
```

Gli script hanno sempre la priorità sugli stream di file negli stati `ready_to_read_cursor` o `paused`. Uno stream di file messo in pausa mentre gli script vengono eseguiti riprende automaticamente appena la coda degli script si svuota.

---

## Macchina a stati degli stream

Ogni stream in coda attraversa i seguenti stati (fino a 4 passaggi per tick di 10 ms):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor : file aperto / comando pronto
    ready_to_read_cursor --> read_cursor : nessuna richiesta in sospeso
    ready_to_read_cursor --> pause : pausa richiesta
    read_cursor --> send_gcode_command : linea G-code letta
    read_cursor --> end : cursor == totalSize
    send_gcode_command --> wait_for_ack : limite comandi in corso raggiunto
    send_gcode_command --> ready_to_read_cursor : crediti disponibili
    send_gcode_command --> ready_to_read_cursor : gate di flusso chiuso - yield + salvataggio riga
    wait_for_ack --> ready_to_read_cursor : ok ricevuto
    wait_for_ack --> wait_for_ack : 2 s di silenzio, realtime? keepalive
    wait_for_ack --> error : errore ricevuto, comando rifiutato
    wait_for_ack --> error : timeout 10 s, collegamento perso
    pause --> paused
    paused --> resume : notifica di ripresa
    resume --> paused : _resume_pending impostato
    error --> end
    end --> [*]
```

Il keepalive `?` viene inviato sul percorso ad alta priorità (senza crediti di flusso), quindi il timeout di 10 s si attiva solo in caso di collegamento morto, non durante un feed hold o una lunga sosta (dwell). Lo stesso ping di 2 s protegge una porta di flusso chiusa: se i ping restano senza risposta per 10 s, il collegamento viene dichiarato perso. Un `error:` è un ack negativo di esattamente una riga: viene rilasciato un credito, lo stream corrente e lo stream di file principale passano a `error` (`command_rejected`); non c'è reinvio. Dettagli: [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "ACK, timeout, and errors".

---

## Porte del controllo di flusso CNC

`gcodeHostFlowCanSendLine()` valuta quattro condizioni prima che una normale riga di G-code possa essere inviata:

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"blocchi del planner > soglia?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ istantanea di rx_bytes_free?"}
    OK["✅ si può inviare"]
    BLOCK["🚫 yield to ready_to_read_cursor\n(save line - scripts refresh Bf)"]

    SEND --> C1
    C1 -- No  --> BLOCK
    C1 -- Sì --> C2
    C2 -- No  --> BLOCK
    C2 -- Sì --> C3
    C3 -- No  --> BLOCK
    C3 -- Sì --> C4
    C4 -- No  --> BLOCK
    C4 -- Sì --> OK
```

| Gate | Soglia |
|------|-----------|
| **credito ok** | `getStreamMaxInFlight()` — 4 per FluidNC / grblHAL / GRBL |
| **Buffer del planner** | ≤ 5 blocchi liberi → bloccato (`kPlannerBlocksThreshold`) |
| **Finestra RX (rigida)** | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B, GRBL: 128 B come valore predefinito, aggiornato da `[OPT:]` |
| **Snapshot dei byte RX** | `|Bf:bytes|` dell'ultimo report di stato |

Il flusso della stampante 3D (preparazione per Marlin) mantiene solo il credito ok (1 riga in volo) e la stessa finestra RX basata sul conteggio dei caratteri (120 B): il Marlin classico non ha il report del planner `|Bf:|`.

---

## Confronto degli handler del firmware

| Funzionalità | `cnc_grbl` | `cnc_fluidnc` | `cnc_grblhal` |
|---------|-----------|--------------|---------------|
| Report di stato | Poll `?` a intervallo | Auto-report (`$Report/Interval`) | Poll `?` / auto-report (`$481`) |
| File della scheda SD | Solo SD della pulsantiera (in streaming) | SD del firmware (`$SD/Run=`) | SD del firmware (comando di esecuzione del firmware) |
| Macchina a token MPG | No | No | Sì (4 stati, `0x8B`) |
| Query di homing | Solo `$22` | Per asse (`$/axes/x/homing/…`) | `$22` + `$44`–`$49` |
| Formato errore | `error:N` (codici 1–38) | `error:N` (codici 1–152) | `error:N` (codici 1–88, 253) |
| Formato allarme | `ALARM:N` (codici 1–9) | `[MSG:ERR:…]` ricco | `ALARM:N` (codici 1–21) |
| Buffer RX | 128 B (da `[OPT:]`) | 256 B | 1024 B |
| Fasi di avvio | 4 fasi | 6 fasi | 10 fasi |
| Esecuzione delle macro | Streaming dalla SD della pulsantiera | `$SD/Run=<path>` | Comando di esecuzione del firmware |

---

## Priorità e bypass urgente

I messaggi ad alta priorità ignorano completamente il controllo di flusso:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)\nFlusso bypass - testa della TX\n(tempo reale: !, ~, 0x18, 0x85, ?)"]
    QUEUE["Coda RX normale\nMacchina a stati stream + controllo del flusso"]

    MSG --> CHK
    CHK -- Sì --> URG
    CHK -- No  --> QUEUE
```

---

## Linee perse, overflow dell'input e reset

Una linea persa nel percorso verso o dal controller compromette la contabilità dei crediti ok (un `ok` non arriva mai, oppure arriva per una linea che l'host non conosce). L'host gestisce ogni perdita in modo esplicito invece di attendere un timeout. Il rilevamento non prevede allocazioni di memoria e funziona da qualsiasi task (`main/core/esp3d_client.cpp`); il task dell'host consuma i flag in `handle()`.

| Evento | Rilevamento | Reazione dell'host |
|---|---|---|
| **Saturazione della memoria** (caso A) — una linea di input rifiutata perché l'heap è sotto la riserva di ammissione (6144 B liberi / 2048 B come blocco più grande; per il collegamento CNC le linee vitali scendono a 3072 / 1024 B) | `esp3d_rx_overflow_raise()` | Pulizia completa di ogni coda, avviso critico, **input chiuso**: ogni input viene rifiutato tranne il collegamento CNC e i singoli comandi realtime di sicurezza (`! ~ ? 0x18 0x85`) finché l'utente non preme Restart o Recover. L'icona e la schermata di stato del firmware mostrano `ERROR` finché l'input è chiuso |
| **Overflow del buffer locale** (caso B) — una coda di una sola origine piena mentre la memoria è a posto | `esp3d_rx_buffer_lost(origin)` | Viene eliminata solo quella origine, con avviso non bloccante; un lavoro SD proveniente da un'altra origine continua |
| **Linea per il controller non inviata** (errore di scrittura, coda TX piena sul client di output CNC) | `esp3d_tx_line_lost(client)` | Reset del flusso, stream arrestati, avviso "Lines to CNC not sent: stream stopped" |
| **Linea di input isolata scartata** in condizioni di memoria scarsa (nessun burst) | `esp3d_rx_isolated_drop_take()` | Linea scartata, nessuna pulizia; avviso "Low memory: command dropped" (al massimo una volta ogni 10 s) |
| **Reset della sessione del controller** — banner di benvenuto dopo un soft reset o un riavvio del controller | il gestore del firmware chiama `gcodeHostService.requestControllerSessionReset()` | `consumeControllerSessionReset()` elimina lo stato dell'host; un lavoro in corso viene interrotto con un messaggio |
| **Restart / Recover dell'utente** (schermata di stato del firmware, avviso critico) | `gcodeHostService.resetAll()` | Attende fino a 500 ms che il tick dell'host sia inattivo, elimina ogni coda, azzera i flag di overflow, **riapre l'input** e chiude l'avviso critico. Se viene rifiutato (timeout), il soft reset inviato successivamente attiva comunque il percorso di reset della sessione |

Le pulizie chiamate da altri task (`resetAll()`, `purgeByOrigin()`, `purgeByRequestId()`) vengono eseguite con la stessa esclusione del tick dell'host (`_emergency_stopping` + attesa dell'inattività). Dettagli:[gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) ("Purges from another task") e [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3 "Low-memory admission guard".

---

## Mappa dei file sorgente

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

## Documentazione dei componenti principali

| Documento | Argomento |
|----------|-------|
| `docs/architecture/gcode_host_architecture.md` | Divisione tra flusso core e di dominio, collegamento CMake, ambito dei test |
| `docs/architecture/gcode_host_streaming_flow.md` | Dettagli della macchina a stati, semantica di pausa/ripresa/annullamento, gate di flusso |
| `docs/architecture/esp3d_message_priority_system.md` | Instradamento dei messaggi normali e ad alta priorità |
| `docs/architecture/connection_management.md` | Ciclo di vita del trasporto, stato della connessione |
| `docs/features/feature_resource_matrix.md` | Compatibilità delle funzionalità, modello di utilizzo WiFi/CNC |
| `docs/guides/esp32_memory_constraints.md` | Heap, frammentazione, regole di allocazione per i nodi di streaming |
| `docs/guides/esp3d_log_guide.md` | Macro `esp3d_log`, strumentazione del flusso |
| `docs/ongoing_reflection/input_overflow_postmortem.md` | Casi di overflow dell'input A / B, S7 (anello UART), S21 (perdita TX), stato dei test |

## Moduli correlati

- [none_target](none_target.md)


## Documenti di progettazione (repository)

- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)
