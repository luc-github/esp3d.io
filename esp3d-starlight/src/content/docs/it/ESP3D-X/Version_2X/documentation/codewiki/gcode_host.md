---
title: "Modulo GCode Host"
---

# Modulo GCode Host

Il modulo `gcode_host` è il **pianificatore centrale dei comandi CNC** del firmware della pulsantiera. Ogni comando G-code o ESP in uscita — sia sia digitato interattivamente, sia avviato da una macro, sia trasmesso da un file — viene ordinato, modulato nel ritmo e confermato attraverso questo modulo. Applica il controllo di flusso, serializza le sorgenti di comandi concorrenti e gestisce l'intero ciclo di vita delle attività di streaming.

---

## Documentazione correlata

| Documento | Argomento |
|----------|-------|
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Divisione tra flusso core e dominio, collegamento CMake, ambito dei test |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Dettagli sulla macchina a stati, semantica di pausa/ripresa/annullamento, gate di flusso |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Instradamento dei messaggi a priorità normale e ad alta priorità |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del trasporto, stato della connessione |
| [`Core_Platform_&_Infrastructure.md`](Core_Platform_and_Infrastructure.md) | Classe base ESP3DClient, sistema di messaggi |

---

## 1. Scopo e posizione del modulo

Il modulo `gcode_host` si colloca tra tutti i produttori di comandi (schermate dell'interfaccia utente, macro, handler HTTP/WebSocket, il sottosistema dei comandi) e il singolo trasporto di output attivo (seriale, USB-Serial, Bluetooth SPP/BLE, Socket o WebSocket). È l'**unico proprietario del canale CNC in uscita**.

```mermaid
graph TB
    subgraph Producers
        UI[Schermate dell'interfaccia<br/>jog / stato / macro]
        CMD[ESP3DCommands<br/>ESP700 / ESP701]
        HTTP[HTTP / WebSocket<br/>handler]
        MACRO[Gestore macro<br/>Script SD / flash]
    end

    GH["ESP3DGCodeHostService<br/>(gcode_host)"]

    subgraph Transports["Trasporti di output - uno attivo"]
        SER[UART seriale]
        USB[Seriale USB]
        BT[BT SPP / BLE]
        SOCK[Socket / WebSocket]
    end

    CNC["Firmware CNC<br/>FluidNC / grblHAL / GRBL"]

    Producers -->|"process(msg)"| GH
    GH -->|"dispatch verso _outputClient"| Transports
    Transports <-->|byte| CNC
    CNC -->|"ok / error / status"| Transports
    Transports -->|Messaggi RX| GH
```

---

## 2. Architettura di alto livello

Il modulo è suddiviso in un **core indipendente dal target** e in un'**implementazione del flusso per famiglia di firmware**. La suddivisione è definita a tempo di compilazione da CMake — non c'è polimorfismo a tempo di esecuzione.

```mermaid
graph LR
    subgraph Core["Core - main/modules/gcode_host/"]
        HSvc["ESP3DGCodeHostService<br/>Code · Macchina a stati · I/O file<br/>Timeout · Purge · ESP700 API"]
        XStr["ESP3DXStream<br/>Orchestratore del trasporto"]
    end

    subgraph Flow["Flusso - main/target/family/modules/gcode_host/"]
        CNC_F["Flusso CNC - target/cnc/<br/>credito ok + gate planner/RX"]
        NONE_F["Flusso None - target/none/<br/>Passthrough permissivo"]
        FUT_F["Flusso 3D - target/3dprinter/ ⬜<br/>Stub fino a Marlin"]
    end

    subgraph Handler["Handler - main/target/firmware/"]
        FNC[Handler FluidNC]
        GBH[Handler grblHAL]
        GBL[Handler GRBL]
    end

    HSvc -->|"gcodeHostFlow*()"| Flow
    XStr --> HSvc
    HSvc -->|"esp3dGcodeHandler.*"| Handler
```

**Responsabilità dei livelli:**

| Livello | Percorso | Ruolo |
|-------|------|------|
| **Core** | `main/modules/gcode_host/` | Code, task FreeRTOS, I/O file, macchina a stati, `_forwardUrgent`, API ESP700/701 |
| **Flusso CNC** | `main/target/cnc/modules/gcode_host/` | Credito `ok` + gate planner-buffer/RX-window — attivo oggi |
| **Flusso None** | `main/target/none/modules/gcode_host/` | Passthrough permissivo per `TARGET_FW_NONE` |
| **Flusso 3D ⬜** | `main/target/3dprinter/modules/gcode_host/` | Stub finché lo streaming con checksum di Marlin non è implementato |
| **Handler** | `main/target/cnc/<fw>/` | Analizza i report di stato, mantiene le cache dei buffer, `hasAck()`, `isRealTimeCommand()` |

---

## 3. Mappa dei file sorgente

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

## 4. Strutture dati principali

### `ESP3DGcodeStream`

Ogni elemento in coda — che sia un singolo comando, un batch multi-comando o un percorso di file — è un nodo `ESP3DGcodeStream` allocato nell'heap:

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `id` | `uint64_t` | Timestamp di creazione in ms — usato anche come base per la durata del job |
| `requestId` | `uint` | Tag di origine per `purgeByRequestId()` (0 = senza tag, mai eliminato) |
| `totalSize` | `uint64_t` | Lunghezza in byte della stringa del payload o dimensione del file |
| `processedSize` | `uint64_t` | Byte confermati come elaborati (usato per il report dei progressi) |
| `cursorPos` | `uint64_t` | Posizione di lettura corrente nel payload o nel file |
| `type` | `ESP3DGcodeHostStreamType` | Classificazione dello stream (vedi tabella sottostante) |
| `state` | `ESP3DGcodeStreamState` | Stato corrente della macchina a stati |
| `auth_type` | `ESP3DAuthenticationLevel` | Contesto di autenticazione trasportato dall'origine |
| `active` | `bool` | Impostato dalla selezione dello stream; gli stream non attivi sono mantenuti in attesa senza elaborazione |
| `dataStream` | `char*` | Stringa del payload o percorso del filesystem allocato nell'heap |
| `realtime` | `bool` | Byte di comando realtime (da `ESP3DMessage::realtime`): inviato nudo, senza `\n`, senza flow credit, senza attesa di ack (a14) |
| `origin` | `ESP3DClientType` | Client di origine di uno stream di comandi (`no_client` per file e script interni): permette a un overflow del buffer locale di eliminare solo quella sorgente (a14) |

`_addStream()` / `_addStreams()` prendono il flag `realtime` e l'`origin`. Un fallimento nell'allocazione (heap esaurito, per esempio sotto un flusso di input dei client) scarta il comando con un log di errore; se non gestita, l'eczione usava `abort()` per terminare il task host.

### `ESP3DPurgeCommand`

Usato nell'overload sequenziale della purge per comandi post-purge ordinati con ritardi tra i comandi:

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `cmd` | `const char*` | Stringa del comando da inviare con priorità alta dopo la purge |
| `delay_ms` | `uint32_t` | Ritardo applicato dopo l'invio di questo comando (0 = nessuno) |

### Tipi di stream (`ESP3DGcodeHostStreamType`)

| Tipo | Origine | Coda | Descrizione |
|------|--------|-------|-------------|
| `single_command` | UI / API | `_scripts` | Un comando G-code o ESP |
| `multiple_commands` | API | `_scripts` | Batch di comandi separati da newline/punto e virgola |
| `fs_script` | Macro | `_scripts` | File del filesystem flash, eseguito immediatamente (priorità) |
| `sd_script` | Macro | `_scripts` | File della scheda SD, eseguito immediatamente (priorità) |
| `fs_stream` | ESP700 | `_streams` | Job con file flash trasmesso riga per riga |
| `sd_stream` | ESP700 | `_streams` | Job con file della scheda SD trasmesso riga per riga |

La distinzione tra `*_script` e `*_stream` è stabilita in `_add_stream()` dal flag `executeFirst`: gli script entrano nella coda `_scripts` a priorità; gli stream entrano nella coda `_streams` (job principale).

---

## 5. Sistema a doppia coda

Il servizio mantiene due liste indipendenti, ciascuna protetta dal proprio mutex:

```mermaid
graph TB
    subgraph Scripts["_scripts  -  coda immediata / prioritaria"]
        S1[single_command]
        S2[multiple_commands]
        S3[fs_script]
        S4[sd_script]
    end

    subgraph Streams["_streams  -  coda di compiti file a lunga esecuzione"]
        M1["fs_stream - compito 1"]
        M2["fs_stream - compito 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Stream attivo<br/>_current_stream_ptr"]

    Scripts -->|"ha la precedenza"| SEL
    Streams -->|"fallback quando _scripts è vuoto"| SEL
    SEL --> ACT
```

**Regole di selezione (valutate a ogni tick di `handle()`):**

1. Se `_scripts` non è vuoto, la sua voce iniziale diventa lo stream attivo.
2. Se `_scripts` è vuoto e `_streams` contiene una voce, questa diventa attiva.
3. Solo gli stream di file (`fs_stream`, `sd_stream`) possono essere **interrotti** da uno script in arrivo; gli stream di comando vengono eseguiti fino al termine senza interruzioni.
4. Uno stream di file può essere interrotto solo mentre si trova nello stato `ready_to_read_cursor` o `paused`.
5. Quando tutti gli script sono esauriti e uno stream principale in pausa ha `_resume_pending` impostato, la selezione dello stream provoca automaticamente il riavvio del job (stato `start`).

Profondità massima della coda: **50 voci** (`ESP3D_MAX_STREAM_SIZE`) per coda, in modo indipendente; gli elementi aggiunti in eccesso vengono scartati con un log di errore a frequenza limitata (al massimo una volta ogni 2 s).

---

## 6. Macchina a stati dello stream

Ogni `ESP3DGcodeStream` attraversa i seguenti stati, guidato da `_handle_stream_states()` fino a **4 passaggi per tick di `handle()`** (configurabile tramite `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE`):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start : stream accodato

    start --> ready_to_read_cursor : file aperto / comando pronto
    start --> error : apertura non riuscita

    ready_to_read_cursor --> read_cursor : nessuna richiesta in sospeso
    ready_to_read_cursor --> pause  : pausa richiesta (solo stream principale)
    ready_to_read_cursor --> abort  : annullamento richiesto (solo stream principale)

    read_cursor --> send_gcode_command : linea di G-code letta
    read_cursor --> send_esp_command   : comando ESP rilevato
    read_cursor --> end                : cursor == totalSize
    read_cursor --> error              : lettura non riuscita

    send_gcode_command --> wait_for_ack         : ack necessario E limite in-flight raggiunto
    send_gcode_command --> ready_to_read_cursor : ack non necessario O crediti disponibili
    send_gcode_command --> ready_to_read_cursor : gate di flusso chiuso - yield + salvataggio riga
    send_gcode_command --> error                : nessuna connessione / allocazione non riuscita

    wait_for_ack --> ready_to_read_cursor : ok ricevuto e crediti disponibili
    wait_for_ack --> error                : timeout 10 s

    send_esp_command --> ready_to_read_cursor : continua la lettura
    send_esp_command --> end                  : single_command completato
    send_esp_command --> error                : allocazione non riuscita

    pause --> paused : script di pausa accodato o ignorato
    paused --> resume : notifica di ripresa ricevuta

    resume --> paused : script di ripresa accodato, _resume_pending impostato

    abort --> end : script di arresto accodato o ignorato

    error --> end : pulizia e notifica all'utente

    end --> [*] : Nodo stream liberato
```

**Stati di blocco** — la macchina a stati non esegue ulteriori passaggi nello stesso tick quando entra in uno di questi:
`wait_for_ack`, `paused`, `pause`, `error`, `end`, `abort`

---

## 7. Ciclo di esecuzione (`handle()`)

`handle()` viene chiamato ogni `ESP3D_GCODE_HOST_TASK_TICK_MS` millisecondi (predefinito **10 ms**) dal task FreeRTOS dedicato (`esp3d_gcode_host_task`, Core 0, priorità 14):

```mermaid
sequenceDiagram
    participant Task as gcode_host_task
    participant H  as handle()
    participant N  as _handle_notifications()
    participant S  as _handle_stream_selection()
    participant M  as _handle_msgs() - coda RX
    participant ST as _handle_stream_states() - fino a 4 passaggi
    participant GH as esp3dGcodeHandler.handle()

    loop ogni 10 ms
        Task ->> H  : chiamata
        H  ->> N  : controlla le notifiche FreeRTOS di pausa/ripresa/annullamento (indici 1 / 2 / 3)
        H  ->> S  : seleziona lo stream attivo (gli script prima degli stream)
        H  ->> M  : svuota la coda RX - ok / errore / stato dal firmware
        H  ->> ST : fa avanzare la macchina a stati (max 4 passaggi, si arresta sullo stato bloccante)
        H  ->> GH : tick del gestore del firmware
    end
```

**a14:** `handle()` chiama prima `consumeControllerSessionReset()` (vedi §11b). La durata del tick per fase viene registrata a livello di debug (strumentazione temporanea, 2026-11-01).

> **Perché RX prima degli stati?** Un `ok` ricevuto in `_handle_msgs()` rilascia `wait_for_ack` in modo che la catena `ready → read → send` possa completarsi nello **stesso tick** — critico per il throughput dello streaming single-line di GRBL su seriale/USB/BT.

---

## 8. Controllo del flusso CNC

L'implementazione del flusso CNC (`target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp`) sottopone ogni riga di G-code a quattro verifiche concorrenti prima di consentirne la trasmissione:

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"planner blocks > threshold?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ Bf-bytes snapshot?"}
    OK["✅ si può inviare"]
    BLOCK["🚫 passa il controllo a ready_to_read_cursor<br/>(salva la riga - possono essere eseguiti script per aggiornare Bf)"]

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

| Gate | Meccanismo | Soglia |
|------|-----------|-----------|
| **credito ok** | contatore `pending_ok` (righe inviate meno ok ricevuti) | `getStreamMaxInFlight()` — 4 su FluidNC / grblHAL |
| **Buffer del planner** | `|Bf:blocks|` dal report di stato in cache | ≤ 5 blocchi → bloccato |
| **Finestra RX (rigida)** | anello locale delle lunghezze in byte sulla linea dei byte in volo; push all'invio, pop su ok o errore | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B |
| **Istantanea dei byte RX** | ultimo valore `|Bf:bytes|` dal report di stato | la riga deve rientrare; gate inattivo fino alla ricezione del primo report |

### API Flow (una implementazione compilata per build)

| Funzione | Chiamata quando |
|----------|-------------|
| `gcodeHostFlowReset()` | inizio dello stream, abort, clear-all, errore |
| `gcodeHostFlowCanSendLine(len)` | prima del TX nello stato `send_gcode_command` |
| `gcodeHostFlowOnLineSent(cmd)` | dopo un dispatch riuscito — incrementa `pending_ok`, esegue il push dell'anello RX |
| `gcodeHostFlowOnAck()` | su `ok` in RX — decrementa `pending_ok`, esegue il pop dell'anello RX |
| `gcodeHostFlowOnNack()` | su `error:N` in RX — decrementa `pending_ok`, esegue il pop dell'anello RX |
| `gcodeHostFlowAtInFlightCap()` | dopo l'invio — decide se entrare in `wait_for_ack` |
| `gcodeHostFlowPendingOk()` | interroga il numero corrente di crediti in volo |

### Yield del Flow-Gate (prevenzione del livelock)

Quando il gate rifiuta una riga in `send_gcode_command`, lo stream **non resta in attesa** lì — quello stato non è interrompibile, quindi gli script in coda (il poller di stato `?` di GRBL che aggiorna `|Bf:|`) non verrebbero mai eseguiti e il gauge del planner non riaprirebbe mai il gate. Piuttosto:

1. La riga già letta viene salvata: `_flow_pending_line`, `_flow_pending_stream`, `_flow_pending_cursor`.
2. Lo stream esegue lo yield e torna a `ready_to_read_cursor` (interrompibile — gli script possono essere eseguiti).
3. Al reinserimento in `read_cursor`, la riga salvata viene ripristinata e lo stream torna direttamente a `send_gcode_command` senza rileggerla dal file.
4. In pausa/abort con una riga in sospeso, `cursorPos` viene riportata a `_flow_pending_cursor` così che la ripresa rilegga correttamente la riga (coerente con `_openFile` / `fseek` alla ripresa).

### Keepalive / Watchdog del collegamento

Sia `wait_for_ack` sia gli stati con flow-gate chiuso condividono la stessa regola del watchdog, indipendentemente dall'intervallo di polling impostato dall'utente:

- Dopo **`ESP3D_WAIT_ACK_KEEPALIVE_MS`** (2 s) di silenzio: viene inviato un `?` realtime a **priorità alta** (nessun credito di flow consumato) — un controller attivo risponde sempre a `?` anche in Hold o durante una dwell.
- Dopo **`ESP3D_COMMAND_TIMEOUT`** (10 s) di silenzio totale: reset del flow, stream impostato sullo stato `error` (`time_out`), `communication_lost` mostrato nella barra di stato.
- **I report di stato azzerano il timeout (a14).** I report CNC `<…>` sono di tipo `response`, non `status`; ora vengono riconosciuti (stesso test di `isStatus()` degli handler) e azzerano il timeout, altrimenti un comando che tratteneva il suo `ok` per più di 10 s (`$H` homing, `G4` lungo, feed hold) terminava comunque in `time_out` anche se il `?` di keepalive era stato risposto.

---

## 9. Priorità e bypass urgente

Il servizio instrada i messaggi in base a `ESP3DMessagePriority` immediatamente dentro `process()`:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)<br/>Re-instradamento verso _outputClient<br/>Accodamento in testa alla TX<br/>(nessun flusso, nessuna attesa di ack)"]
    QUEUE["addRxData(msg)<br/>Coda RX normale<br/>Macchina a stati dello stream + controllo di flusso"]

    MSG --> CHK
    CHK -- Sì --> URG
    CHK -- No  --> QUEUE
```

**I messaggi ad alta priorità (urgenti) li ignorano completamente:**
- La coda RX e la macchina a stati del flusso
- Tutti i gate del controllo di flusso CNC
- L'attesa dell'ACK e il monitoraggio dei timeout

Comandi urgenti tipici: feed hold `!`, cycle start `~`, soft reset `0x18`, jog cancel `0x85`, flussi probe/estop, keepalive `?` iniettato dal watchdog e comandi di annullamento post-purge iniettati da `_sendHighPriorityCommand()`.

Vedi [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) per la riferimento completo al routing delle priorità.

---

## 10. Pausa / Ripresa / Annullamento

Pausa, ripresa e annullamento vengono segnalati tramite notifiche di task FreeRTOS su indice dedicato (pausa=1, ripresa=2, annullamento=3; l'indice 0 è il segnale di risveglio generale). Riguardano solo il **flusso principale** (`_current_main_stream_ptr`), non gli script arbitrari.

```mermaid
sequenceDiagram
    participant UI      as Thread UI
    participant Host    as gcode_host_task
    participant Scripts as coda _scripts
    participant Job     as compito fs_stream

    UI   ->> Host    : pause() - xTaskNotifyGiveIndexed(1)
    Note over Host   : Applicato in ready_to_read_cursor<br/>solo quando current == main stream.<br/>Lo script (ad es. ? poller) viene eseguito per primo fino al termine.
    Host ->> Job     : state = paused
    opt _pause_script configurato
        Host ->> Scripts : _add_stream(pause_script)
        Scripts -->> Host: lo script viene portato a termine
    end

    UI   ->> Host    : resume() - xTaskNotifyGiveIndexed(2)
    Host ->> Job     : state = resume → torna a paused, _resume_pending = true
    opt _resume_script configurato
        Host ->> Scripts : _add_stream(resume_script)
    end
    Note over Host   : _handle_stream_selection rileva<br/>_scripts vuoto + _resume_pending<br/>→ innesca start (riapertura del file + fseek)
    Host ->> Job     : stato = start → ready_to_read_cursor

    UI   ->> Host    : abort() - xTaskNotifyGiveIndexed(3)
    Host ->> Job     : stato = abort → end
    opt _stop_script configurato
        Host ->> Scripts : _add_stream(stop_script)
    end
```

**Invarianti principali:**

| Regola | Motivo |
|------|--------|
| Pausa/abort in sospeso rinviati mentre uno **script** è attivo | Impedisce di bloccare uno script di polling `?` nello stato `pause` (reinserendo `_pause_script` a ogni tick) |
| `_resume_pending` ritarda il riavvio del job finché `_scripts` non è svuotato | Impedisce che le righe del job vengano inviate prima dello script di ripresa (ad esempio il movimento prima del riavvio del mandrino) |
| Le richieste obsolete vengono scartate quando lo stream principale termina | Non devono attivarsi sul job successivo |
| Seconda ripresa ignorata mentre `_resume_pending` è attivo | Nessuna doppia iniezione di script |
| Pausa ignorata se la stampante è già in pausa | Nessun reinserimento in coda degli script di pausa |
| La pausa durante lo script di ripresa annulla `_resume_pending` | Il job resta in pausa invece di alternare stati |
| `abortAll()` elimina tutte le voci `_streams` in coda dopo il job corrente | Gli script vengono conservati (lo script di stop deve comunque essere eseguito) |

---

## 11. API di purge

Le funzioni di purge svuotano atomicamente i comandi in coda e opzionalmente iniettano un comando ad alta priorità subito dopo. Controllano l'accesso al task host usando `_emergency_stopping` + `_waitHandleIdle(timeout)` (50 ms per le purge, 500 ms per `resetAll()`) prima di modificare le code. In caso di timeout la purge viene **rifiutata**, mai forzata: gli elenchi restano intatti e viene inviato solo il comando successivo alla purge. Vedi [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "Purges from another task":

```mermaid
sequenceDiagram
    participant Caller as Caller - ad esempio jog_screen
    participant Flag   as _emergency_stopping
    participant Host   as tick di handle()
    participant Q      as code RX / TX / _scripts

    Caller ->> Flag   : _emergency_stopping = true
    Caller ->> Host   : _waitHandleIdle(timeout) - attende il termine del tick in corso (false = purge rifiutata)
    Caller ->> Q      : purgeRxByOrigin / purgeRxByRequestId
    Caller ->> Q      : purgeTxByOrigin / purgeTxByRequestId
    Caller ->> Q      : cancella le voci _scripts corrispondenti<br/>azzera _current_stream_ptr prima di free (nessun puntatore pendente)
    opt commandAfterPurge impostato
        Caller ->> Host : _sendHighPriorityCommand(cmd)
    end
    Caller ->> Flag   : _emergency_stopping = false
```

### Metodi di purge disponibili

| Metodo | Filtro | Caso d'uso tipico |
|--------|--------|-----------------|
| `purgeByOrigin(origin, cmd?)` | origine `ESP3DClientType` | Annulla tutti i comandi da una specifica origine di input |
| `purgeByRequestId(id, cmd?)` | `uint requestId` | Annulla i comandi contrassegnati con un ID noto (ad es. tutte le mosse jog) |
| `purgeByRequestId(id, cmds[], n)` | `uint requestId` + comandi sequenziati successivi al purge | Arresto jog graduale con decelerazione progressiva e ritardi tra i comandi |

> Il Request ID `0` è **non contrassegnato** e non viene mai abbinato da `purgeByRequestId`. Il campo `stream->id` è un timestamp di creazione — non è un request ID e non deve essere confrontato come tale.

---

### 11b. Reset, overflow e API di sessione (a14)

| Metodo | Thread | Ruolo |
|--------|--------|------|
| `resetAll()` | qualsiasi (UI) | Scarta tutto ciò che l'host detiene: comandi e job in coda (incluso quello corrente), stato del flow-control, coda RX; azzera il latch di overflow dell'input. Chiamato con un soft reset del controller (Restart, Recover, reset prima della ripresa): il controller scarta il suo buffer, quindi non arriverebbe mai un `ok` per la riga in corso. Usa `_waitHandleIdle(500)`; rifiutato in caso di timeout (il soft reset raggiunge comunque il controller e il suo banner scarta lo stato dell'host nel task host) |
| `inputOverflowLatched()` | qualsiasi | `esp3d_rx_input_closed()`: impostato da un overflow dell'input, azzerato solo da `resetAll()`; gli indicatori di stato mostrano un errore finché è impostato |
| `requestControllerSessionReset()` | task RX di destinazione | Il welcome banner è arrivato (soft reset da qualsiasi origine, o riavvio del controller): imposta un flag atomico |
| `consumeControllerSessionReset()` | task host | Applica un reset di sessione in sospeso (scarta lo stato dell'host; messaggio locale se un job è stato annullato). Chiamato all'inizio di `handle()` e da `sendStartupCommands()` dell'handler prima di mettere in coda qualsiasi cosa, così la sequenza di avvio rieseguita non viene mai scartata |

`_waitHandleIdle(timeout_ms = 50)` restituisce `false` quando il tick è ancora in esecuzione al momento del timeout e, in tal caso, chi lo chiama non deve toccare le liste o i puntatori allo stream (un `resetAll()` forzato ha causato un `LoadProhibited` in `_handle_stream_selection()`, 2026-11-01). Chiamato dal task host stesso restituisce `true` immediatamente. Attende un tick FreeRTOS reale (10 ms con `CONFIG_FREERTOS_HZ=100`): un'attesa più breve è un semplice yield e, da LVGL (priorità 15), non ha mai permesso al task host (14, stesso core) di completare il suo tick.

**Overflow dell'input:** quando la protezione per la bassa memoria ha rifiutato i messaggi in arrivo, i comandi in coda non sono più affidabili. L'host scarta tutto, job incluso; durante un job invia anche un feed hold (il controller continua a eseguire le mosse presenti nel suo buffer; Restart gli esegue poi un soft reset). L'host viene avvisato una volta per episodio (i valori dell'heap dopo il purge permettono di distinguere un'inondazione da una perdita), lo stato viene ripubblicato così gli indicatori mostrano l'errore e si apre l'avviso critico ([firmware_status.md](firmware_status.md)). Mentre l'input è chiuso, le righe già messe in coda da un transport vengono scartate e anche i comandi normali della pulsantiera sono bloccati (gli ack delle righe eliminate ancora presenti nel controller verrebbero attribuiti a essi); passano solo le risposte CNC e i comandi realtime.

**Overflow del buffer locale (caso B):** `_purgeOrigin(origin)` elimina solo i messaggi RX / TX e gli script in coda di una singola origine, con un avviso locale; il resto continua a funzionare. `_cncResponsesLost()` gestisce le risposte CNC perse o le righe non inviate al CNC (`esp3d_tx_line_lost`, S21): reset del flusso e stream arrestati con un errore. Una riga di input isolata scartata in caso di memoria scarsa viene segnalata al massimo una volta ogni 10 s. I log dei messaggi rifiutati e della lista di script piena sono limitati (1 al secondo, con un contatore). Modello completo: [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

---

## 12. Selezione del trasporto di output (`ESP3DXStream`)

`ESP3DXStream` viene eseguito come **task FreeRTOS `tftStream`** (Core 0). Avvia `gcodeHostService` e poi avvia esattamente un client di trasporto di output in base all'impostazione del client di output persistita in NVS:

```mermaid
flowchart TD
    BEGIN["ESP3DXStream::begin()"]
    READ["getOutputClient() da NVS"]

    SER["serialClient.begin()"]
    USB["usbSerialClient.begin()"]
    BT_SPP["btSerialClient.begin()"]
    BT_BLE["btBleClient.begin()"]
    SOCK["esp3dSocketClient.begin()<br/>o rinviato ai servizi di rete su WiFi STA"]
    WSC["esp3dWebsocketClient.begin()<br/>o rinviato ai servizi di rete su WiFi STA"]
    CDC["usbCdcDeviceClient.begin()<br/>(task proprio, USB_CDC_DEVICE_FEATURE)"]

    BEGIN --> READ
    READ -->|serial| SER
    READ -->|usb_serial| USB
    READ -->|bt_serial| BT_SPP
    READ -->|bt_ble| BT_BLE
    READ -->|socket_client| SOCK
    READ -->|websocket_client| WSC
    READ -->|usb_cdc_device| CDC
```

Il client del dispositivo USB CDC (a14) viene avviato qui come link CNC indipendentemente da quanto indicato `[ESP935]` (quell'impostazione riguarda il ruolo del canale dei comandi); esegue il proprio task, quindi `handle()` non lo interroga.

`handle()` in `ESP3DXStream` interroga tutti i client di transport attivi una volta per tick (tranne `esp3dSocketClient`, che è gestito interamente dal proprio task RX per evitare scritture interlacciate sul canale TCP).

Vedi [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per i dettagli sul ciclo di vita del transport.

---

## 13. ACK, timeout e gestione degli errori

Le risposte del firmware sono classificate da `esp3dGcodeHandler.getType()` in `_parseResponse()`:

| Classe di risposta | Azione nell'host |
|----------------|----------------|
| `ack` (`ok`) | `gcodeHostFlowOnAck()` — rilascia un credito; esce da `wait_for_ack` quando i crediti sono liberi; termina `single_command` quando `pending_ok == 0`. Solo un comando già inviato (`wait_for_ack`) può essere terminato da un ack (a14): un `ok` inatteso (per esempio la risposta al `$I` del transport) terminava il comando singolo successivo prima che venisse inviato, che andava così perso |
| `status` (`<...>`, tipo `response`) | Aggiorna il timeout; l'handler aggiorna la cache del planner/RX da `\|Bf:\|` |
| `error` (`error:N`) | `gcodeHostFlowOnNack()` — rilascia un credito; imposta lo stream corrente **e** quello principale a `error` (`command_rejected`); nessun reinvio automatico |
| Altro | Ignorato dal gcode host (registrato come "useless response") |

Un `error:` senza crediti in sospeso (out-of-query) viene mostrato solo nella barra di stato e non influisce sullo stato dello stream.

---

### Classificazione realtime dell'input del client (a14)

Il testo ricevuto da un client (console seriale, telnet, WebUI…) non contiene alcun tipo di comando; l'host lo classifica una volta sola e il tipo viene poi trasportato da `stream->realtime`, senza mai essere ricalcolato. Un singolo byte è realtime quando è un comando realtime noto **o qualsiasi byte in 0x80–0xFF**: il protocollo grbl 1.1 (così come grblHAL e FluidNC) riserva l'intervallo ASCII esteso ai comandi realtime e il controller scarta quelli sconosciuti. Inviato con un `\n`, il controller eliminerebbe il byte e risponderebbe alla riga vuota con un `ok` che l'host interpreta come relativo al proprio comando in sospeso (desincronizzazione, S20; osservato con un `0xFE` parassita sulla console seriale USB all'avvio). I caratteri di controllo 0x00–0x1F non vengono riclassificati (significato specifico del firmware). Anche un comando realtime messo in coda con priorità normale (per esempio il ping `?` del client socket) viene inviato così com'è, senza credito di riga e senza attesa di ack.

---

## 14. Convenzione di escape dei comandi

Per i tipi `single_command` e `multiple_commands`, i comandi sono separati da un `;` o `\n` non escape. I caratteri che devono comparire letteralmente vengono sottoposti a escape prima di arrivare a `_add_stream()`:

| Da inviare letteralmente | Da scrivere nella stringa del comando |
|-------------------|-----------------------------|
| `;` | `\;` |
| `\` | `\\` |
| `\;` (due caratteri) | `\\\;` |

Qualsiasi altra sequenza `\x` viene mantenuta verbatim (il backslash viene preservato). Gli escape vengono risolti una volta sola in `_add_stream()` prima che la stringa venga salvata in `dataStream`. I percorsi dei file (`fs_stream`, `sd_stream`) non vengono mai sottoposti a escape né divisi.

---

## 15. Costanti principali regolabili

Tutte le costanti possono essere sovrascritte per scheda in `bsp/tasks_def.h`:

| Costante | Predefinito | Effetto |
|----------|---------|--------|
| `ESP3D_GCODE_HOST_TASK_TICK_MS` | 10 ms | Intervallo tra le chiamate di `handle()`. **Non abbassarlo sotto il periodo di tick di FreeRTOS** (`CONFIG_FREERTOS_HZ=100` → minimo 10 ms; valori inferiori vengono arrotondati a `vTaskDelay(0)`, trasformando il task host con priorità 14 in un busy loop che affama LVGL sul Core 1) |
| `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` | 4 | Passi della macchina a stati per tick. **Leva preferita per il throughput** — 4 ≈ 100 righe/s; 8 ≈ 200 righe/s senza costi di wakeup aggiuntivi |
| `ESP3D_COMMAND_TIMEOUT` | 10 000 ms | Timeout senza risposta → stream `error` + `communication_lost`. Solo per grblHAL: l'impostazione del timeout di homing (`esp3d_homing_timeout`, secondi, predefinito 120, letta tramite `esp3dGcodeHandler.getHomingTimeoutMs()`) al posto di questa mentre `firmware_status` è `HOME` (grblHAL resta silenzioso durante un ciclo di homing e risponde a `$H` solo alla fine), vedi `ack_timeout_ms()` → `linkSilenceTimeoutMs()` (pubblica, usata anche dal timeout di inattività di seriale / seriale USB / USB CDC) |
| `ESP3D_WAIT_ACK_KEEPALIVE_MS` | 2 000 ms | Silenzio prima di inviare il keepalive `?` (sia in `wait_for_ack` sia con il flow gate chiuso) |
| `ESP3D_MAX_STREAM_SIZE` | 50 | Numero massimo di voci per coda (`_scripts` e `_streams` in modo indipendente) |
| `STREAM_CHUNK_SIZE` | Specifico della scheda | Dimensione del buffer di lettura del file — PSRAM (`heap_caps_malloc(MALLOC_CAP_SPIRAM)`) quando `ESP3D_PSRAM_FEATURE` è impostato, altrimenti DRAM |

---

## 16. Codici di errore (`ESP3DGcodeHostError`)

| Codice | Nome | Causa |
|------|------|-------|
| 0 | `no_error` | — |
| 1 | `time_out` | Nessuna risposta del firmware entro `ESP3D_COMMAND_TIMEOUT` |
| 2 | `data_send` | Invio del transport non riuscito |
| 4 | `ack_number` | Disallineamento della sequenza di ACK |
| 5 | `memory_allocation` | `malloc` ha restituito `nullptr` |
| 10 | `unknow` | Errore non classificato |
| 11 | `file_not_found` | Il file non esiste nel filesystem |
| 12 | `file_system` | Errore di accesso o stat del filesystem |
| 13 | `empty_file` | Dimensione del file segnalata come 0 |
| 14 | `access_denied` | Apertura del file negata |
| 15 | `cursor_out_of_range` | `fseek` alla posizione del cursore non riuscito |
| 16 | `list_full` | Coda al limite di `ESP3D_MAX_STREAM_SIZE` |
| 17 | `aborted` | Stream interrotto su richiesta dell'utente |
| 18 | `command_too_long` | La riga supera i 255 byte |
| 19 | `no_connection` | Nessun client di uscita configurato al momento dell'invio |
| 20 | `command_rejected` | Il firmware ha restituito `error:N` (ack negativo di una riga) |

---

## 17. Riepilogo dell'interazione tra i componenti

```mermaid
graph TB
    subgraph gcode_host_module["Modulo gcode_host"]
        XS["ESP3DXStream<br/>streamTask · Core 0"]
        GHS["ESP3DGCodeHostService<br/>gcode_host_task · Core 0"]
        FLOW["gcodeHostFlow*<br/>CNC / None / stub 3D"]
    end

    CMD["ESP3DCommands"]
    FS["ESP3DGlobalFileSystem"]
    VAL["ESP3DValues<br/>job_status · job_progress<br/>job_duration · status_bar_label"]
    TRANS["Servizio di traduzione"]
    NOTIF["Servizio di notifica"]
    GH["ESP3DGCodeHandlerService<br/>per target del firmware"]
    TC["Client di trasporto attivo<br/>seriale / USB / BT / socket"]

    XS  -->|"begin + handle"| GHS
    XS  -->|begin| TC
    GHS <-->|"gcodeHostFlow*()"| FLOW
    GHS -->|"open / read / close"| FS
    GHS -->|"set_value"| VAL
    GHS -->|traduci| TRANS
    GHS -->|"sendMSG"| NOTIF
    GHS <-->|"handle + classify RX"| GH
    GHS -->|smistamento| CMD
    CMD -->|"process to client"| TC
    TC  -->|messaggi RX| GHS
```

---

## 18. Note di build

- **PSRAM:** quando `ESP3D_PSRAM_FEATURE` è definito, il buffer di lettura del file viene allocato dalla PSRAM tramite `heap_caps_malloc(MALLOC_CAP_SPIRAM)`. Senza PSRAM, viene utilizzato un array fisso in DRAM di `STREAM_CHUNK_SIZE` byte.
- **Selezione del flusso in CMake:** `cmake/features.cmake` aggiunge il percorso di inclusione corretto (`-I main/target/<family>/modules/gcode_host`) in modo che venga compilato esattamente un `esp3d_gcode_host_flow.cpp` per ogni famiglia di target. Consulta [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) per la mappatura CMake completa.
- **Slot di notifica FreeRTOS:** `CONFIG_FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES` deve essere **≥ 4** (wake=0, pause=1, resume=2, abort=3). Un `static_assert` all'interno di `_handle_notifications()` lo verifica in fase di compilazione.
- **Vincoli di memoria:** consulta [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per le indicazioni sulla frammentazione dell'heap rilevanti per le allocazioni dei nodi di stream e dei messaggi.
- **Log:** la strumentazione del flusso usa `esp3d_log` (verbose standard, sempre presente nelle build). Consulta [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) per i livelli di log e la configurazione del backend.
