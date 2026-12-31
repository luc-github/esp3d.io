---
title: "Modulo CNC GRBL"
---

# Modulo CNC GRBL

## Panoramica

Il modulo `cnc_grbl` è il livello di integrazione del firmware GRBL 1.1 per la pulsantiera CNC PiBot. Implementa l'interfaccia `ESP3DGCodeHandlerService` specificamente per il protocollo GRBL 1.1, gestendo la comunicazione bidirezionale con un controller GRBL collegato su qualsiasi trasporto (UART seriale, seriale USB, Bluetooth SPP/BLE o socket TCP).

Il modulo è responsabile di:

- **Analisi del protocollo** — decodifica di ogni tipo di risposta prodotta da GRBL 1.1 (report di stato, conferme `ok`, codici di errore/allarme, impostazioni, stato del parser, risultati della sonda, versione del firmware)
- **Emissione dei comandi** — invio di G-code e byte realtime di GRBL attraverso il pipeline unificato dei messaggi, con priorità e formattazione corrette
- **Ciclo di vita della connessione** — gestione di una sequenza di avvio a 4 fasi che configura GRBL e popola le osservabili dell'interfaccia
- **Polling dello stato** — emissione di query `?` periodiche, poiché GRBL non dispone di auto-reporting lato firmware
- **Integrazione del controllo di flusso** — esposizione della capacità dei blocchi del planner e del buffer RX alle porte del controllo di flusso in streaming in `cnc_gcode_host_flow`
- **Cronologia dei messaggi** — mantenimento di un buffer anulare thread-safe dei messaggi INFO/ERROR del firmware per la visualizzazione nella schermata di stato del firmware

Questo modulo è una delle tre implementazioni di target CNC. Per le varianti complementari vedi [cnc_fluidnc.md](cnc_fluidnc.md) e [cnc_grblhal.md](cnc_grblhal.md). L'interfaccia astratta (null) che ogni target deve soddisfare si trova in `main/target/none/esp3d_gcode_handler_service.h`.

---

## Architettura

### Posizione nello stack del firmware

```mermaid
flowchart TD
    subgraph UI["Framework dell'interfaccia (LVGL - Core 1)"]
        GrblScreens["Schermate di grbl_module\n(status, jog, probe, files, change_tool)"]
        SharedScreens["Schermate CNC condivise\n(main, settings, macros, jog, status)"]
    end

    subgraph Core["Piattaforma core"]
        Values["ESP3DValues\n(store osservabile)"]
        Commands["ESP3DCommands\n(dispatch)"]
        Settings["ESP3DSettings\n(NVS)"]
    end

    subgraph Integration["Integrazione del firmware CNC"]
        GcodeHost["ESP3DGCodeHostService\n(gcode_host)"]
        FlowCtrl["gcodeHostFlow\n(cnc_gcode_host_flow)"]
        GrblHandler["ESP3DGCodeHandlerService\n(cnc_grbl - questo modulo)"]
    end

    subgraph Transport["Trasporti di comunicazione"]
        Serial["Seriale / Seriale USB"]
        BT["Seriale BT / BLE"]
        Socket["TCP Socket Client"]
    end

    GrblScreens -->|legge| Values
    SharedScreens -->|legge| Values
    GrblHandler -->|scrive| Values
    GrblHandler -->|"sendGcode → dispatch"| Commands
    Commands -->|instrada| GcodeHost
    GcodeHost -->|gate di flusso| FlowCtrl
    FlowCtrl -->|interroga la capacità| GrblHandler
    GcodeHost -->|invia byte| Transport
    Transport -->|byte RX| GrblHandler
    GrblHandler -->|legge| Settings
```

### Relazioni tra i componenti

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

    ESP3DGCodeHandlerService "1" --> "0..*" FirmwareMessage : memorizza
    ESP3DGCodeHandlerService ..> ESP3DGCodeHostService : aggiunge macro con addStream
    ESP3DGCodeHandlerService ..> ESP3DValues : pubblica lo stato
    gcodeHostFlow ..> ESP3DGCodeHandlerService : interroga la capacità
```

---

## File sorgente

| File | Ruolo |
|---|---|
| `main/target/cnc/grbl/esp3d_gcode_handler_service.h` | Interfaccia pubblica, definizioni di tipi, macro dei comandi realtime di GRBL |
| `main/target/cnc/grbl/esp3d_gcode_handler_service.cpp` | Implementazione completa di tutta la logica di parsing, dispatch e ciclo di vita |

Il singleton globale è `esp3dGcodeHandler` (definito nel `.cpp`).

---

## Riferimento dei comandi realtime di GRBL

I comandi realtime sono valori a singolo byte inviati senza newline e senza attendere un `ok`. Vengono elaborati immediatamente dall'handler di interrupt di GRBL.

```mermaid
mindmap
  root((Comandi realtime GRBL))
    Base
      ? Report di stato 0x3F
      ! Pausa avanzamento 0x21
      ~ Avvio ciclo 0x7E
      Ctrl-X Soft reset 0x18
    Estesi
      0x83 Commutazione porta di sicurezza
      0x84 Porta di sicurezza
      0x85 Annullamento jog
    Override avanzamento
      0x90 100%
      0x91 +10%
      0x92 -10%
      0x93 +1%
      0x94 -1%
    Override rapido
      0x95 100%
      0x96 50%
      0x97 25%
    Override mandrino
      0x99 100%
      0x9A +10%
      0x9B -10%
      0x9C +1%
      0x9D -1%
      0x9E Stop
    Override refrigerante
      0xA0 Commutazione liquido
      0xA1 Commutazione nebulizzazione
```

Tutte le costanti sono definite come macro con letterali di stringa (`GRBL_RT_*`) nell'header e vengono passate direttamente a `sendGcode()` con `cmdType = ESP3DCommandType::realtime`.

---

## Flusso di dispatch dei comandi

Tutti i comandi, realtime o normali, attraversano la stessa pipeline unificata. Priorità e tipo di comando sono ortogonali: un comando realtime può essere ad alta priorità (ad esempio arresto di emergenza) oppure a priorità normale (ad esempio la query di stato `?` che deve rispettare l'ordine della coda).

```mermaid
sequenceDiagram
    participant Caller as Schermata / Handler
    participant sendGcode as sendGcode()
    participant Commands as ESP3DCommands::dispatch()
    participant GcodeHost as ESP3DGCodeHostService
    participant FlowCtrl as gcodeHostFlow
    participant Transport as Trasporto output

    Caller->>sendGcode: data, cmdType, priority
    sendGcode->>sendGcode: Determina needsNewline\nrealtime=false, normal=aggiungi newline se mancante
    sendGcode->>sendGcode: Alloca ESP3DMessage\norigine verso stream, imposta priorità
    sendGcode->>Commands: dispatch(msg)
    Commands->>GcodeHost: process(msg)

    alt priority == high
        GcodeHost->>Transport: Inoltra immediatamente, bypass del flusso
    else priority == normal
        GcodeHost->>FlowCtrl: gcodeHostFlowCanSendLine(len)
        FlowCtrl->>FlowCtrl: Controlla limite in-flight max 4\nControlla blocchi planner\nControlla finestra RX
        GcodeHost->>Transport: Invia quando le porte si liberano
    end

    Transport-->>GcodeHost: Risposta RX
    GcodeHost->>sendGcode: async processCommand(response)
```

### Sicurezza del buffer di stack fisso

`sendGcode()` usa un buffer di stack di 256 byte (nessuna allocazione nell'heap, nessuna VLA) quando deve essere aggiunta una newline. I comandi più lunghi di 254 byte vengono rifiutati con un log di errore. Questo soddisfa le regole di sicurezza della memoria per i sistemi embedded: allocazione singola e limitata, nessun `malloc`, nessun `std::string` nel percorso critico.

---

## Ciclo di vita della connessione

### Sequenza di avvio (macchina a stati a 4 fasi)

Alla prima connessione (o alla riconnessione), `sendStartupCommands()` esegue un'inizializzazione sequenziale a 4 fasi. Ogni chiamata avanza di una fase per ogni invocazione, per evitare di bloccare il task LVGL.

```mermaid
stateDiagram-v2
    [*] --> Wait : begin() chiamato
    Wait : In attesa del controller\nserver_status == C
    Wait --> Phase0 : report di stato, banner o risposta $I

    Phase0 : Fase 0 - Report mask\n$10=2\nWPos + Bf in ogni stato
    Phase1 : Fase 1 - Dump impostazioni\n$$\nanalizza $22 homing enable, $13 report unit
    Phase2 : Fase 2 - Stato del parser\n$G\nrisolve unità G20/G21, WCS, codici M
    Phase3 : Fase 3 - Primo stato\n?\npopola posizioni + stato del firmware
    Done : startup_sent = true\nPolling attivo

    Phase0 --> Phase1 : ok ricevuto
    Phase1 --> Phase2 : ok ricevuto
    Phase2 --> Phase3 : ok ricevuto
    Phase3 --> Done : stato analizzato

    Done --> Wait : resetStartupCommandsSent()\nriconnessione del transport o banner di Grbl
```

**Modifiche di a14:**

- `handle()` applica prima un reset della sessione del controller in sospeso (`gcodeHostService.consumeControllerSessionReset()`) **prima** che qualsiasi comando di avvio del tick venga messo in coda, così la purge non può mai scartare la sequenza di avvio riavviata. La sequenza inizia poi solo quando `server_status` è `C` (report di stato, banner di benvenuto o risposta a `$I`), come in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md): non viene inviato nulla alla cieca su una linea silenziosa, dove i comandi attenderebbero per sempre il loro `ok`.
- **`$10=2`** (prima `$10=3`): WPos più buffer. Ogni valore riportato viene arrotondato a 3 decimali, quindi una posizione calcolata da due valori arrotondati (MPos − WCO) può differire di 0,001, per esempio subito dopo `G92 X0` su una posizione a mezzo micron. La posizione di lavoro è quella che viene azzerata e con cui si lavora, quindi viene riportata esattamente; MPos è calcolato (WPos + WCO).
- **`$13`** nel dump di `$$` fornisce l'unità delle posizioni nei report di stato (`report_unit`), indipendentemente da G20/G21. Il G-code in uscita non viene analizzato: l'interfaccia web invia di nuovo `$G` dopo i propri comandi modal e quando si apre la schermata di jog.
- **Banner di Grbl = nuova sessione:** il controller si è riavviato (accensione o reset software) e ha scartato il proprio buffer. L'handler chiama `gcodeHostService.requestControllerSessionReset()` (l'host scarta il proprio stato in corso e qualsiasi job in esecuzione; applicato sul task host, prima la purge), poi `resetStartupCommandsSent()`.

#### Reset thread-safe (pattern del contatore di generazione)

Qualsiasi task (RX seriale, connessione BT, handler di riconnessione LVGL) può chiamare `resetStartupCommandsSent()` in qualsiasi momento. La funzione si limita ad incrementare atomicamente un contatore di generazione. Il reset effettivo (`_startup_commands_sent = false`, `_startup_commands_phase = 0`) viene applicato dal task host all'**inizio** di `sendStartupCommands()`, tra le transizioni di fase, così la macchina a stati non osserva mai uno stato di reset parziale.

```mermaid
sequenceDiagram
    participant AnyTask as Qualsiasi task RX o LVGL
    participant HostTask as Task GCode Host
    participant Handler as esp3dGcodeHandler

    AnyTask->>Handler: resetStartupCommandsSent()\n_startup_reset_generation++
    HostTask->>Handler: sendStartupCommands() al tick successivo
    Handler->>Handler: gen != _startup_reset_applied\napplyStartupReset()\nphase=0, sent=false
    Handler->>Handler: Invia Fase 0 $10=2
```

---

## Analisi del protocollo

### Classificazione dei tipi di dati (`getType`)

Prima di smistare una linea ricevuta, l'host gcode chiama `getType()` per classificarla. Questo determina se rilasciare un credito `ok`, se la linea viene instradata verso `processCommand()`, ecc.

```mermaid
flowchart TD
    IN[Riga ricevuta] --> STRIP[Rimuovi gli spazi iniziali]
    STRIP --> EMPTY{Vuota o CRLF?}
    EMPTY -->|sì| T_EMPTY[empty_line]
    EMPTY -->|no| STATUS{Inizia con una parentesi angolare?}
    STATUS -->|sì| T_RESP[risposta a processStatus]
    STATUS -->|no| ACK{Ancoraggio ok all'inizio?}
    ACK -->|sì| T_ACK[ack - rilascia il credito di flusso]
    ACK -->|no| COMMENT{Punto e virgola, cancelletto o parentesi?}
    COMMENT -->|sì| T_COMMENT[commento]
    COMMENT -->|no| GCODE{M, G o T seguiti da un numero?}
    GCODE -->|sì| T_GCODE[gcode]
    GCODE -->|no| DOLLAR{Inizia con il simbolo del dollaro?}
    DOLLAR -->|sì| T_ESP[esp_command]
    DOLLAR -->|no| RT{Carattere realtime singolo?}
    RT -->|sì| T_GCODE2[gcode]
    RT -->|no| ERRPFX{Due punti dopo error o ALARM?}
    ERRPFX -->|sì| T_ERR[error]
    ERRPFX -->|no| GRBLPUSH{Grbl / MSG / GC / PRB / VER / OPT?}
    GRBLPUSH -->|sì| T_RESP2[risposta]
    GRBLPUSH -->|no| T_UNK[sconosciuto]
```

> **Nota sulla rilevazione di `ok`**: `getType()` usa un controllo ancorato — `ptr[0]=='o' && ptr[1]=='k'` seguito da un controllo del terminatore — non `strstr`. Una corrispondenza di sottostringa classificherebbe in modo errato come ACK i nomi di file o altre righe contenenti "ok", corrompendo la contabilità dei crediti del controllo del flusso in streaming.

### Elaborazione delle risposte (`processCommand`)

```mermaid
flowchart TD
    CMD[Dati processCommand] --> OK{Inizia con ok?}
    OK -->|sì| RETURN_OK[restituisce true]

    OK -->|no| STAT{isStatus?}
    STAT -->|sì| PS[processStatus]

    STAT -->|no| BANNER{Inizia con Grbl seguito da uno spazio?}
    BANNER -->|sì| CONN[Imposta connection_status=C\nImposta server_status=C\nEstrai fw_version\nrequestControllerSessionReset\nresetStartupCommandsSent]

    BANNER -->|no| ERR{Inizia con error due punti?}
    ERR -->|sì| ERRTBL[Cerca grbl_error_text N\nImposta firmware_status=ERROR:N\nImposta last_error_status=text\naddMessageToHistory ERR]

    ERR -->|no| ALARM{Inizia con ALARM due punti?}
    ALARM -->|sì| ALARMTBL[Cerca grbl_alarm_text N\nImposta firmware_status=ALARM:N\naddMessageToHistory ERR]

    ALARM -->|no| SETTING{$N è uguale al valore?}
    SETTING -->|sì| S22{$22 è uguale a homing?}
    S22 -->|sì| HOMING[Imposta homing_cycle_x/y/z\nhoming_single_x/y/z=0]

    SETTING -->|no| GC{Inizia con la parentesi GC e i due punti?}
    GC -->|sì| PARSER[Imposta parser_state\nEstrai G20/G21 in current_unit]

    GC -->|no| MSG{Inizia con la parentesi MSG e i due punti?}
    MSG -->|sì| MSGSTORE[addMessageToHistory INFO\nSe Pgm End imposta job_status=completed]

    MSG -->|no| PRB{Inizia con la parentesi PRB e i due punti?}
    PRB -->|sì| PROBE[Imposta probe_status]

    PRB -->|no| VER{Inizia con parentesi VER e due punti?}
    VER -->|sì| FWVER[Imposta fw_version\nImposta target_fw_info]

    VER -->|no| OPT{Inizia con parentesi OPT e due punti?}
    OPT -->|sì| FLOWCAP[Imposta planner_blocks\nImposta _stream_rx_buffer_size]

    OPT -->|no| FWD[forwardToScreen - controlla M117]
```

### Analisi dei report di stato (`processStatus`)

Un report di stato GRBL ha la forma:
```
<State|MPos:x,y,z|WCO:x,y,z|FS:feed,spindle|Ov:fo,ro,so|Bf:blocks,bytes|Pn:pins|A:acc>
```
WCO è incluso solo periodicamente da GRBL; WPos viene dedotto quando è assente usando i valori WCO memorizzati.

```mermaid
flowchart TD
    SR[Stringa del report di stato] --> STATE[Estrai lo stato\ntra le parentesi angolari e il primo pipe]
    STATE --> SET_FW[Imposta firmware_status\nImposta server_status=C\nImposta connection_status=C se il trasporto è seriale]

    SR --> MPOS{Pipe, MPos e due punti presenti?}
    MPOS -->|sì| PM[Analizza le coordinate MPos in mpos_data]
    MPOS -->|no| SKIP_MP[mpos_data.present = false]

    SR --> WPOS{Pipe, WPos e due punti presenti?}
    WPOS -->|sì| PW[Analizza le coordinate WPos in wpos_data]

    SR --> WCO{Pipe, WCO e due punti nel messaggio?}
    WCO -->|sì| PWC[Analizza WCO in wco_data]
    WCO -->|no| LOAD[Carica il WCO memorizzato da ESP3DValues]

    PM & PW & PWC & LOAD --> DERIVE[Ricava le posizioni mancanti\nWPos = MPos - WCO\nMPos = WPos + WCO]

    DERIVE --> DISPATCH_POS[Invia MPos a position_mx/my/mz/ma/mb/mc\nInvia WPos a position_wx/wy/wz/wa/wb/wc\nInvia WCO a wco_x/y/z/a/b/c se presente nel messaggio]

    SR --> FS{Pipe, F, S e due punti presenti?}
    FS -->|sì| FEEDSPIN[Imposta feed_rate e spindle_speed]
    FS -->|no| FSEP{Pipe F due punti e Pipe S due punti separatamente?}
    FSEP -->|sì| FEEDSPIN2[Imposta separatamente]

    SR --> OV{Pipe Ov: due punti presenti?}
    OV -->|sì| OVS[Imposta feed_override\nrapid_override\nspindle_override]

    SR --> BF{Pipe Bf: due punti presenti?}
    BF -->|sì| BFPARSE[Imposta buffer_blocks e buffer_bytes\nAggiorna _stream_planner_blocks\nAggiorna _stream_rx_bytes per il controllo del flusso]

    SR --> PN{Pipe Pn: due punti presenti?}
    PN -->|sì| PINS[Imposta pin_states]
    PN -->|no| NOPINS[Azzera pin_states una volta]

    SR --> AC{Due punti presenti in Pipe A?}
    AC -->|sì| ACC[Imposta accessory_states]

    SR --> LN{Due punti presenti in Pipe Ln?}
    LN -->|sì| LINE[Imposta job_current_line]

    SR --> AX[Imposta axis_count dal numero massimo di assi rilevati]
```

---

## Controllo del flusso in streaming

GRBL non prevede alcun handshake lato firmware oltre a `ok`. La pulsantiera implementa un modello di controllo del flusso a 3 porte tramite `cnc_gcode_host_flow` per evitare di saturare il buffer anulare RX e la coda del planner del controller.

```mermaid
flowchart LR
    SEND[Tentativo di inviare la riga\nlunghezza N byte]

    SEND --> INFLIGHT{Ok in sospeso\n>= max_in_flight 4?}
    INFLIGHT -->|sì| BLOCK1[Blocca - limite in-flight]

    INFLIGHT -->|no| PLANNER{Blocchi planner liberi\n<= soglia 1?}
    PLANNER -->|sì| BLOCK2[Blocca - planner pieno]

    PLANNER -->|no| RXWINDOW{inflight_bytes + N+1\n> rx_buffer_size 128?}
    RXWINDOW -->|sì| BLOCK3[Blocca - limite rigido RX]

    RXWINDOW -->|no| RXFREE{N+1 > rx_bytes_free\ndal campo Bf?}
    RXFREE -->|sì| BLOCK4[Blocco - byte RX]

    RXFREE -->|no| SEND_OK[Invia riga\ngcodeHostFlowOnLineSent]

    ACK[Ricezione ok] --> ONACK[gcodeHostFlowOnAck\npending_ok--\ninflight_bytes -= line_len]
```

### Valori di capacità forniti da questo modulo

| Metodo | Predefinito | Origine | Aggiornamento |
|---|---|---|---|
| `getStreamMaxInFlight()` | 4 | Codificato | Mai |
| `getStreamPlannerBlocksFree()` | 15 | `\|Bf:blocks,…\|` | A ogni report di stato |
| `getStreamRxBytesFree()` | 0 | `\|Bf:…,bytes\|` | A ogni report di stato |
| `getStreamRxBufferSize()` | 128 | `[OPT:flags,blocks,rx]` | Una volta all'avvio tramite `$I` |

La risposta `[OPT:]` di `$I` (inviata tramite `getInitCommand()`) affina la dimensione del buffer RX in base al valore effettivo di compilazione della scheda. I gate del controllo del flusso usano questo come limite massimo rigido, indipendentemente da ciò che riporta `|Bf:|`.

---

## Reset prima della ripresa e precisione della posizione (a14)

- `requestResetBeforeResume()` arma una macchina a stati condivisa con i target FluidNC e grblHAL: mentre è armata, un cycle start `~` inviato tramite `sendGcode()` diventa `gcodeHostService.resetAll()` + soft reset `0x18`, quindi una sequenza annullata messa in pausa con `!` (probe o STOP di cambio utensile) non può mai riprendere. Vedi [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14) per gli stati.
- `sendGcode()` imposta `msg->realtime` in base al tipo di comando che conosce, così l'host gcode non lo ricalcola.
- Le posizioni (e il WCO) mantengono la precisione di report del firmware: 3 decimali in mm, 4 in pollici (`report_unit` = `1`).
- Impostazioni di target aggiunte in `esp3d_target_settings_defs.inc`: `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, parametri di probe per asse `esp3d_<axis>_probe_params`, liste di jog con sezioni `mm;…;in;…` e `esp3d_jog_wheel_sensitivity` (build con encoder). Stesse chiavi e stessi valori predefiniti di FluidNC: vedi [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14).

---

## Polling dello stato

GRBL non riporta automaticamente; la pulsantiera deve fare polling. Al termine dell'avvio, `handle()` invia un comando `?` all'intervallo configurato.

```mermaid
sequenceDiagram
    participant Tick as handle() a ogni tick del loop host
    participant Handler as esp3dGcodeHandler
    participant HAL as esp3d_hal::millis()
    participant Send as sendGcode realtime priorità normale

    Tick->>Handler: handle()
    Handler->>Handler: sendStartupCommands() se non già eseguito
    Handler->>HAL: millis()
    HAL-->>Handler: now
    Handler->>Handler: now - last_ping >= polling_interval?
    alt intervallo trascorso
        Handler->>Send: GRBL_RT_STATUS_REPORT
        Send-->>Handler: inoltrato
        Handler->>Handler: last_ping = now
    end
```

L'intervallo di polling è memorizzato in NVS (`esp3d_polling_interval`) e aggiornato a runtime tramite `updateReportingInterval()`. I comandi realtime `?` usano la priorità **normale**, così rispettano l'ordine della coda in uscita e non passano davanti al G-code dell'utente.

---

## Tabelle dei codici di errore e di allarme

GRBL 1.1 riporta solo codici numerici (`error:N`, `ALARM:N`). Il testo leggibile si trova interamente sul lato della pulsantiera.

### Codici di errore (`grbl_error_text`)

| Codice | Testo |
|---|---|
| 1 | Lettera di comando attesa |
| 2 | Formato numero non valido |
| 3 | Istruzione non valida |
| 4 | Valore < 0 |
| 5 | Impostazione disabilitata |
| 6 | Valore < 3 usec |
| 7 | Lettura EEPROM non riuscita. Vengono usati i valori predefiniti |
| 8 | Non inattivo |
| 9 | Blocco del G-code |
| 10 | Homing non abilitato |
| 11 | Overflow della riga |
| 12 | Frequenza dei passi > 30kHz |
| 13 | Controlla la porta |
| 14 | Lunghezza della riga superata |
| 15 | Corsa superata |
| 16 | Comando jog non valido |
| 17 | Impostazione disabilitata (il laser richiede PWM) |
| 20 | Comando non supportato |
| 21 | Violazione del gruppo modale |
| 22 | Avanzamento non definito |
| 23 | Valore del comando non intero |
| 24 | Conflitto di comando tra assi |
| 25 | Parola ripetuta |
| 26 | Nessuna parola di asse |
| 27 | Numero di riga non valido |
| 28 | Parola del valore mancante |
| 29 | Sistema di coordinate non supportato |
| 30 | G53 modalità di movimento non valida |
| 31 | Parole di asse non consentite |
| 32 | Gli archi G2/G3 richiedono parole di asse |
| 33 | Destinazione di movimento non valida |
| 34 | Errore nel raggio dell'arco |
| 35 | Gli archi G2/G3 richiedono una parola di offset |
| 36 | Parole di valore non utilizzate |
| 37 | Errore di asse nell'offset dinamico della lunghezza utensile G43.1 |
| 38 | Numero utensile > max |

### Codici di allarme (`grbl_alarm_text`)

| Codice | Testo |
|---|---|
| 1 | Limite hardware attivato |
| 2 | La destinazione di movimento supera la corsa |
| 3 | Reset durante il movimento |
| 4 | Sonda non riuscita (stato iniziale) |
| 5 | Sonda non riuscita (nessun contatto) |
| 6 | Homing non riuscito (reset) |
| 7 | Homing non riuscito (porta aperta) |
| 8 | Homing non riuscito (sgancio dal fine corsa) |
| 9 | Homing non riuscito (nessun fine corsa) |

Le risposte malformate (nessun codice numerico dopo `error:` o `ALARM:`) vengono memorizzate come testo grezzo invece di essere associate silenziosamente al codice 0.

---

## Cronologia dei messaggi

Il modulo mantiene una coda circolare a dimensione limitata di messaggi del firmware (`[MSG:…]`, `error:N`, `ALARM:N`) per la schermata di stato del firmware.

```mermaid
flowchart LR
    MSG["[MSG:text]"] -->|INFO| ADD
    ERR["error:N"] -->|ERR| ADD
    ALARM["ALARM:N"] -->|ERR| ADD

    ADD["addMessageToHistory\nBlocca _message_history_mutex\nDeque push_back\nRimuove front se dimensione > 30\nSblocca"]

    ADD -->|fuori dal lock| NOTIFY["esp3dXValues.set_value\ncontenuto di message_history\nNotifica la schermata LVGL"]

    SCREEN["FirmwareStatusScreen\nLVGL Core 1"] -->|"getMessageHistory()\ncopia istantanea sotto lock"| ADD
```

- **Capienza**: 30 messaggi (il più vecchio viene eliminato quando è piena)
- **Sicurezza nei thread**: `pthread_mutex_t` protegge la deque. `set_value()` viene chiamata **fuori** dal mutex perché acquisisce internamente il mutex di `ESP3DValues` — mantenere entrambi simultaneamente comporterebbe il rischio di deadlock.
- **API consumer**: `getMessageHistory()` restituisce uno snapshot di `std::vector` (copiato sotto lock) così che i chiamanti non iterino mai una deque attiva.
- **Memoria insufficiente (a14)**: la costruzione della stringa e il push nella deque sono racchiusi in `try` / `catch (std::bad_alloc)`. In caso di OOM nel task RX il messaggio viene scartato e la cronologia precedente viene mantenuta (log di errore con heap libero e blocco più grande), invece di `abort()` che resetta la scheda.

---

## Utilità per M-Code e stato del parser

Il modulo fornisce helper statici usati dalle schermate dell'interfaccia di `grbl_module`:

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
        M3 = 0x01 Mandrino orario
        M4 = 0x02 Mandrino antiorario
        M5 = 0x04 Mandrino spento
        M7 = 0x08 Raffreddante a nebulizzazione
        M8 = 0x10 Raffreddante abbondante
        M9 = 0x20 Raffreddante spento
    }
```

| Helper | Scopo |
|---|---|
| `parseMCodes(gc_state)` | Restituisce una bitmask dei codici M attivi dalla stringa di stato del parser `[GC:]` |
| `is_mcode_set(mcodes, mask)` | Verifica un singolo bit di codice M |
| `extractWCS(parser_state)` | Estrae il sistema di coordinate di lavoro attivo (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Estrae un valore numerico dal carattere di prefisso (ad es. `'F'`, `'S'`, `'T'`) |
| `isRealTimeCommand(cmd)` | Restituisce true per i byte realtime a singolo byte (0x3F, 0x21, 0x7E, 0x18, 0x83–0x85, 0x90–0x9E, 0xA0–0xA1) |

---

## Esecuzione delle macro

GRBL non ha una scheda SD nel firmware. Le macro sono file memorizzati sulla **SD della pulsantiera** e trasmessi in streaming dall'host gcode.

```mermaid
sequenceDiagram
    participant Screen as macrosScreen / UI
    participant Handler as esp3dGcodeHandler
    participant GcodeHost as gcodeHostService

    Screen->>Handler: runMacroFile("/macros/mymacro.nc")
    Handler->>Handler: Antepone "/sd" al percorso
    Handler->>GcodeHost: addStream("/sd/macros/mymacro.nc", admin, executeAsMacro=true)
    GcodeHost-->>Screen: lo streaming inizia in testa alla coda degli script
```

Impostando `executeAsMacro = true` il flusso viene posizionato all'**inizio** della coda degli script, in modo che venga eseguito prima di qualsiasi lavoro in coda.

---

## Router delle schermate dell'interfaccia web

Il `grbl_module` registra il proprio router di schermate `createScreen()` in `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`. Tutta la creazione delle schermate per la variante GRBL passa attraverso questa funzione. Le schermate sono condivise con le altre varianti CNC dove possibile (vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).

```mermaid
flowchart TD
    CS[tipo createScreen] --> MAIN[main → mainScreen]
    CS --> STATUS[status → statusScreen]
    CS --> JOG[jog → jogScreen]
    CS --> PROBE[probe → probeScreen specifico per GRBL]
    CS --> FILES[files → filesScreen pulsantiera SD con file_scan_task]
    CS --> TOOL[change_tool → changeToolScreen specifico per GRBL]
    CS --> MACROS[macros → macrosScreen]
    CS --> SETTINGS[settings → settingsScreen]
    CS --> SETTINGS_LIST[settings_list → settingsListScreen]
    CS --> INFO[information → informationScreen]
    CS --> SPLASH[splash → splashScreen]
    CS --> LANG[languages → languagesScreen]
    CS --> BAUD[baudrate → baudrateScreen]
    CS --> CONN[connection_status → connectionStatusScreen]
    CS --> POLL[polling → pollingScreen]
    CS --> SCAN[scan_bt / wifi_scan / server_scan in base alle flag di build]
```

### Schermate specifiche di GRBL

| Schermata | File | Differenza principale rispetto alle altre |
|---|---|---|
| `filesScreen` | `grbl/screens/files_screen.cpp` | Scansiona la **SD della pulsantiera** usando `file_scan_task` + `dirent`; nessun elenco di file del firmware |
| `probeScreen` | `grbl/screens/probe_screen.cpp` | Legge il valore `probe_status` impostato dal parser `[PRB:]` |
| `changeToolScreen` | `grbl/screens/change_tool_screen.cpp` | Cambio utensile tramite ignore o sequenza di probe; nessuna tabella utensili lato firmware |

---

## Differenze principali rispetto ai target correlati

| Funzionalità | cnc_grbl (questo modulo) | [cnc_fluidnc](cnc_fluidnc.md) | [cnc_grblhal](cnc_grblhal.md) |
|---|---|---|---|
| Report di stato | Poll di `?` a intervallo | Report automatico (nessun polling necessario) | Poll di `?` a intervallo |
| File della scheda SD | Solo SD della pulsantiera | SD del firmware (web FS di FluidNC) | SD del firmware (grblHAL) |
| Homing | Solo `$H` per tutti gli assi tramite `$22` | Configurabile per asse | Configurabile per asse |
| Formato errore | `error:N` numerico | `error:N` uguale | `error:N` uguale |
| Formato allarme | `ALARM:N` numerico | `[MSG:ERR …]` formato ricco | `ALARM:N` uguale |
| Query dello stato del parser | `$G` restituisce `[GC:…]` | `$G` restituisce `[GC:…]` | `$G` restituisce `[GC:…]` |
| Capacità del buffer RX | 128 B predefiniti, raffinata da `[OPT:]` | Framing WebSocket più grande | Configurabile |
| Comando di inizializzazione all'avvio | `$I` tramite `getInitCommand()` | `$I` | `$I` |
| Report multilinea | Non usato | Non usato | Usato per alcune risposte |
| Esecuzione delle macro | In streaming dalla SD della pulsantiera | Comando di esecuzione verso la SD del firmware | Comando di esecuzione verso la SD del firmware |

---

## Valori osservabili pubblicati

Questo modulo scrive su `ESP3DValues` a ogni ciclo di analisi dello stato. Vedi [values.md](values.md) per il riferimento completo dello store osservabile.

| ESP3DValuesIndex | Impostato da | Trigger |
|---|---|---|
| `firmware_status` | `processStatus`, `processCommand` | Stato dal report di stato, errore, allarme |
| `server_status` | `processStatus`, banner, risposta a `$I` | Stato valido, banner `Grbl ` o risposta a `$I` |
| `connection_status` | `processStatus`, banner, risposta a `$I` | Trasporto seriale / UART Ext confermato |
| `report_unit` | `processCommand` | `$13=` nel dump `$$` (`0` mm, `1` inch) |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | `\|MPos:` nello stato |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | `\|WPos:` o derivato |
| `wco_x/y/z/a/b/c` | `processStatus` | `\|WCO:` quando presente nel messaggio |
| `axis_count` | `processStatus` | Numero massimo di assi rilevato nelle posizioni |
| `feed_rate` | `processStatus` | `\|FS:` o `\|F:` |
| `spindle_speed` | `processStatus` | `\|FS:` o `\|S:` |
| `feed_override` | `processStatus` | `\|Ov:` campo 0 |
| `rapid_override` | `processStatus` | `\|Ov:` campo 1 |
| `spindle_override` | `processStatus` | `\|Ov:` campo 2 |
| `buffer_blocks` | `processStatus` | `\|Bf:` campo 0 |
| `buffer_bytes` | `processStatus` | `\|Bf:` campo 1 |
| `pin_states` | `processStatus` | `\|Pn:`; azzerato una volta quando il campo è assente (tutti i pin rilasciati) |
| `accessory_states` | `processStatus` | `\|A:` |
| `job_current_line` | `processStatus` | `\|Ln:` |
| `fw_version` | `processCommand` | `[VER:]` o banner `Grbl ` |
| `target_fw_info` | `processCommand` | `[VER:]` o banner `Grbl ` |
| `planner_blocks` | `processCommand` | `[OPT:]` |
| `parser_state` | `processCommand` | `[GC:]` |
| `current_unit` | `processCommand` | G20/G21 in `[GC:]` |
| `homing_cycle_x/y/z` | `processCommand` | impostazione `$22=` |
| `homing_single_x/y/z` | `processCommand` | `$22=` sempre `"0"` per GRBL |
| `probe_status` | `processCommand` | `[PRB:]` |
| `last_error_status` | `processCommand` | `error:N` o `ALARM:N` |
| `job_status` | `processCommand` | `[MSG:Pgm End]` |
| `message_history` | `addMessageToHistory` | Qualsiasi messaggio INFO/ERR |
| `status_bar_label` | `forwardToScreen` | comando `M117` |

---

## Documentazione correlata

- [cnc_fluidnc.md](cnc_fluidnc.md) — Integrazione del firmware FluidNC (target correlato)
- [cnc_grblhal.md](cnc_grblhal.md) — Integrazione del firmware grblHAL (target correlato)
- [gcode_host.md](gcode_host.md) — Pipeline di streaming e architettura del controllo di flusso
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — Implementazione del controllo di flusso a 3 gate
- [values.md](values.md) — Store osservabile `ESP3DValues`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo di vita del trasporto e modello di stato della connessione
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — Core dell'host GCode e suddivisione del flusso CNC
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — Dettagli sulla macchina a stati dello streaming
- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Panoramica del sistema di schermate dell'interfaccia
