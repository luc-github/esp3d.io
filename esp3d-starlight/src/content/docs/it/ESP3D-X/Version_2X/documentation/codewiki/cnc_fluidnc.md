---
title: "cnc_fluidnc"
---

# cnc_fluidnc

## Introduzione

`cnc_fluidnc` è il **livello di integrazione del firmware CNC specifico per FluidNC**. Implementa `ESP3DGCodeHandlerService`, il punto di contatto unico tra il core generico [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) e il protocollo del firmware FluidNC.

Le sue responsabilità sono:

- Classificare e instradare i byte in ingresso del firmware (stato, `ok`, errori, allarmi, messaggi, voci di file, valori di configurazione).
- Analizzare i report di stato `<State|MPos:|WPos:|WCO:|FS:|Ov:|Pn:|Bf:|SD:…>` e inviare i valori decodificati a [ESP3DValues](values.md).
- Gestire una sequenza di avvio a 6 fasi (intervallo di polling, dimensione dei blocchi del planner, maschera dei report, probe della scheda SD, unità dei report e stato del parser, query di stato iniziale), avviata solo una volta confermato il controller.
- Pianificare le query sulle capacità di homing per asse (`$/axes/x/homing/cycle`, `$/axes/x/homing/allow_single_axis`), un comando per tick dell'interfaccia, per evitare di inondare il trasporto.
- Mantenere un buffer anulare thread-safe della cronologia dei messaggi per i messaggi del firmware `[MSG:ERR:]` e `[MSG:INFO:]`, consumato dalla [firmware_status_screen](firmware_status.md).
- Fornire i parametri di controllo del flusso (`planner_blocks_free`, `rx_bytes_free`, `max_in_flight`) consumati da [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) a ogni controllo del gate TX.

**File sorgente:**
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.h`
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.cpp`

**Istanza globale:** `esp3dGcodeHandler` (usata dal task del gcode host e dal livello dell'interfaccia).

---

## Panoramica dell'architettura

`cnc_fluidnc` si colloca tra il core generico [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) e il firmware FluidNC, traducendo in entrambe le direzioni. Viene selezionato in **fase di compilazione** tramite CMake: esattamente un CNC handler viene compilato per ogni target del firmware.

```mermaid
graph TD
    subgraph transport["Trasporti di comunicazione"]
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

    subgraph cnc_fluidnc["cnc_fluidnc (questo modulo)"]
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
    end

    subgraph values["Core - ESP3DValues"]
        EV[esp3dXValues]
    end

    subgraph ui["Interfaccia - schermate FluidNC"]
        FSS[firmware_status_screen]
        JSC[jog_screen]
        SSC[status_screen]
        PSC[probe_screen]
        FFS[files_screen]
    end

    FluidNC["FluidNC firmware"] -->|UART / TCP / BT / BLE| transport
    transport -->|byte grezzi| GH
    GH -->|processCommand / getType / hasAck| HANDLER
    HANDLER -->|set_value| EV
    EV -->|sottoscrizioni| ui
    HANDLER -->|getStreamPlannerBlocksFree\ngetStreamRxBytesFree| FLOW
    FLOW -->|gcodeHostFlowCanSendLine| GH
    HANDLER -->|sendGcode → dispatch| GH
```

---

## Posizione del modulo nella build

CMake seleziona esattamente un file `esp3d_gcode_handler_service.cpp` per build tramite l'opzione `TARGET_FW_*`. Il contratto dell'handler (nomi dei metodi e firme) è lo stesso per tutti i target; differisce solo la logica di parsing.

| Target CMake | Handler | Firmware |
|---|---|---|
| `TARGET_FW_FLUIDNC` | `main/target/cnc/fluidnc/` | FluidNC (questo modulo) |
| `TARGET_FW_GRBL` | `main/target/cnc/grbl/` | grbl |
| `TARGET_FW_GRBLHAL` | `main/target/cnc/grblhal/` | grblHAL |
| `TARGET_FW_NONE` | `main/target/none/` | Passthrough permissivo |

---

## Tipi principali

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

Salvato nel buffer circolare restituito da `getMessageHistory()`.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;
    std::string         content;
};
constexpr size_t MAX_FIRMWARE_MESSAGE_HISTORY = 30;
```

### `MCodeMask`

Bitmask restituita da `parseMCodes()` per rilevare gli stati attivi di mandrino/refrigerante dallo stato del parser `[GC:]`.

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

### Macro dei comandi realtime di GRBL

Letterali stringa a carattere singolo da usare con `sendGcode(..., ESP3DCommandType::realtime)`. Definite nell'header così che tutti i moduli legati a FluidNC condividano le stesse costanti senza un include separato.

| Macro | Byte | Azione |
|---|---|---|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Richiede il report di stato |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Pausa avanzamento |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Ripresa / avvio ciclo |
| `GRBL_RT_SOFT_RESET` | `0x18` | Soft reset Ctrl-X |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Annulla jog |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Attivazione/disattivazione porta di sicurezza |
| `GRBL_RT_FEED_100_PERCENT` | `0x90` | Override avanzamento 100% |
| `GRBL_RT_FEED_INC_10` … `GRBL_RT_FEED_DEC_1` | `0x91`–`0x94` | Avanzamento ±10% / ±1% |
| `GRBL_RT_RAPID_100_PERCENT` … `GRBL_RT_RAPID_25_PERCENT` | `0x95`–`0x97` | Rapido 100 / 50 / 25% |
| `GRBL_RT_SPINDLE_100_PERCENT` … `GRBL_RT_SPINDLE_STOP` | `0x99`–`0x9E` | Override del mandrino |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Attivazione/disattivazione refrigerante abbondante |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Attivazione/disattivazione nebbia |

---

## Riferimento delle classi — `ESP3DGCodeHandlerService`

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

## Ciclo di vita

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant H as esp3dGcodeHandler
    participant GH as gcodeHostService
    participant FW as FluidNC

    App->>H: begin()
    Note over H: Legge esp3d_polling_interval da NVS\n_started = true

    loop Ogni tick del task gcode_host (~10 ms)
        GH->>H: handle()
        H->>H: sendStartupCommands() [fasi 0-5]
        H->>H: tickHomingQueries() [un comando/tick]
    end

    FW-->>GH: byte grezzi
    GH->>H: getType(data)
    GH->>H: processCommand(data)
    H->>H: set_value() su ESP3DValues

    App->>H: end()
    Note over H: _started = false\nCancella la cronologia dei messaggi
```

---

## Sequenza di avvio

`sendStartupCommands()` avanza attraverso 6 fasi, una per chiamata di `handle()`. Ogni fase invia esattamente un comando e restituisce immediatamente — non blocca.

```mermaid
flowchart TD
    START(["begin() chiamato\n_started = true"])
    WAIT{"server_status == C?\n(report di stato, banner o risposta $I)"}
    P0["Fase 0\n$Report/Interval=N\n(saltata se il polling è disabilitato)"]
    P1["Fase 1\n$planner_blocks"]
    P2["Fase 2\n$10=2\n(WPos + maschera dei report del buffer)"]
    P3["Fase 3\n$SDCARD\n(sondaggio della scheda SD)"]
    P4["Fase 4\n$report_inches + $G\n(unità di report, stato del parser - G20/G21, WCS)"]
    P5["Fase 5\n? (stato in tempo reale)\n_startup_commands_sent = true"]
    DONE(["Avvio completato\nTraguardo dell'heap registrato"])

    START --> WAIT -->|sì| P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> DONE
    WAIT -->|no| START
```

**Attesa del controller (a14):** `handle()` applica prima un reset della sessione del controller in sospeso (`gcodeHostService.consumeControllerSessionReset()`), **prima** che qualsiasi comando di avvio del tick venga messo in coda, così la purge non può mai scartare la sequenza di avvio riavviata. La sequenza inizia quindi solo quando `server_status` è `C` (un report di stato, il banner di benvenuto o la risposta a `$I` hanno confermato il controller), come descritto in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md). Non si invia nulla alla cieca su una linea silenziosa, dove i comandi attenderebbero all'infinito il loro `ok`.

**`$10=2` (a14, prima `$10=3`):** WPos più lo stato del buffer (`|Bf:` è necessario al controllo di flusso). Il report arrotonda ogni valore a 3 decimali, quindi una posizione calcolata da due valori arrotondati (MPos − WCO) può differire di 0.001 (per esempio dopo `G92 X0` su una posizione di mezzo microne). La posizione di lavoro è quella azzerata e con cui si lavora, quindi è quella riportata esattamente; MPos è calcolata (WPos + WCO) e può mostrare invece lo scarto di ±0.001.

**`$report_inches` (a14):** interroga l'unità delle posizioni nei report di stato (`$/report_inches=true|false`, memorizzata in `report_unit`), che è indipendente dall'unità di lavoro G20/G21. Vedi [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

**Banner di benvenuto = nuova sessione (a14):** il banner `Grbl …[FluidNC` significa che FluidNC ha riavviato la sua sessione (soft reset o riavvio): le impostazioni di sessione come `$Report/Interval` vanno perdute. L'handler chiama `gcodeHostService.requestControllerSessionReset()` (il controller ha scartato il suo buffer, quindi l'host elimina il suo stato in corso e qualsiasi job in esecuzione; applicato sul task host, prima la purge), poi `resetStartupCommandsSent()` per riavviare la sequenza di avvio e le query di homing, e `resetToolChangerScan()`. Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

**Handshake di reset (§2.14):** qualsiasi task (RX del trasporto, riconnessione LVGL) chiama `resetStartupCommandsSent()`, che incrementa atomicamente `_startup_reset_generation`. Il task host consuma il contatore in `sendStartupCommands()` tra due fasi, quindi la macchina a fasi non osserva mai uno stato di reset a metà. Il reset effettivo viene applicato da `applyStartupReset()` solo sul task host.

---

## Query di homing

Una volta completata la sequenza di avvio (la sua ultima fase invia `?`, quindi il report di stato che segue le pianifica) e noto il numero di assi, `sendHomingQueries()` pianifica le query sulla capacità di homing per ciascun asse. `tickHomingQueries()` le elabora **un comando per tick di `handle()`** per evitare di saturare il trasporto.

```mermaid
flowchart TD
    SR["processStatus() rileva axis_count > 0"]
    SHQ["sendHomingQueries(axis_count)\nattiva la finestra di ignoramento: _ignore_invalid_statement_count = axis_count * 2\n_homing_query_axes_total = axis_count"]
    TICK["tickHomingQueries() - chiamata a ogni tick di handle()"]
    STEP0["passo 0: $/axes/x/homing/cycle"]
    STEP1["passo 1: $/axes/x/homing/allow_single_axis\npassa all'indice dell'asse"]
    DONE["Tutti gli assi completati\n_homing_queries_sent = true\nMilestone dell'heap registrata"]

    SR --> SHQ
    SHQ --> TICK
    TICK --> STEP0 --> STEP1 --> TICK
    STEP1 -->|ultimo asse| DONE
```

Le build di FluidNC che non dispongono delle impostazioni di homing per asse rispondono con `error:3` / `[MSG:ERR: Invalid $ statement]`. La finestra `_ignore_invalid_statement_count` assorbe esattamente `axis_count * 2` di queste risposte (una per comando, due comandi per asse) senza inoltrarle all'interfaccia come errori reali.

Le righe `[MSG:ERR: ...]` inviate da FluidNC quando non è inserita alcuna scheda SD vengono sempre ignorate (corrispondenza di sottostringa, quindi è coperto qualsiasi codice di errore): `sdmmc_card_init failed code 0x...`, `Failed to mount device`, `filesystem error: SD Card is inaccessible: ESP_...`. Non sono errori del firmware, quindi non impostano `firmware_status` a `ERROR:...` / `last_error_status` né aggiungono una voce alla cronologia dei messaggi. L'elenco è `sd_absent_errors[]` nel ramo `[MSG:ERR:` del gestore di FluidNC.

---

## Classificazione dei dati in ingresso — `getType()`

`getType()` viene chiamato dall'host gcode su ogni riga ricevuta **prima** di `processCommand()`. Restituisce un valore `ESP3DDataType` che governa il rilascio dei crediti del flow control (ack → rilascia uno slot in corso) e l'instradamento.

| Pattern di risposta | `ESP3DDataType` restituito |
|---|---|
| `<…>` (report di stato) | `response` |
| `ok` (ancorato) | `ack` |
| `error:N` | `error` |
| `ALARM:N` | `error` |
| `[MSG:…]`, `[GC:…]`, `[PRB:…]`, `[VER:…]`, `Grbl …` | `response` |
| `/SDCARD:…` | `response` |
| `[DIR:…]`, `[FILE:…]`, `[/sd/…]` o `[/sd …]` | `response` |
| `G…`, `M…`, `T…` (con codice numerico) | `gcode` |
| `$…` | `esp_command` |
| `?`, `!`, `~`, `\x18` (singolo carattere) | `gcode` |
| `[ESPxxx]` | `esp_command` |
| `!` (gcode di emergenza) | `emergency_command` |
| `[ESP701]` | `emergency_command` |
| `;`, `#`, `(` | `comment` |
| riga vuota | `empty_line` |
| altrimenti | `unknown` |

> **Ancoraggio dell'ack:** solo una riga i cui primi due byte sono `ok` seguiti da spazio, newline o `\0` rilascia un credito del flow control. Una corrispondenza di sottostringa (ad esempio un nome di file contenente "ok") non deve rilasciare un credito.

---

## Elaborazione dei dati in ingresso — `processCommand()`

`processCommand()` viene chiamato per ogni riga non classificata come ack. Restituisce `true` se la riga è stata riconosciuta e consumata.

```mermaid
flowchart TD
    DATA["linea di dati ricevuta"]
    OK{"inizia con 'ok'?"}
    STATUS{"isStatus() = '<...>'?"}
    GRBL{"inizia con 'Grbl ...[FluidNC'?"}
    ERROR{"inizia con 'error:'?"}
    ALARM{"inizia con 'ALARM:'?"}
    CFG{"inizia con '$' e contiene '='?"}
    GC{"inizia con '[GC:'?"}
    HOMED{"inizia con '[MSG:Homed'?"}
    MSGERR{"inizia con '[MSG:ERR:'?"}
    MSGMACHINE{"inizia con '[MSG:Machine:'?"}
    MSGINFO{"inizia con '[MSG:INFO:'?"}
    DIR{"inizia con '[DIR:', '[/sd/' o '[/sd '?"}
    FILE{"inizia con '[FILE:'?"}
    PRB{"inizia con '[PRB:'?"}
    VER{"inizia con '[VER:'?"}
    SDCARD{"inizia con '/SDCARD:'?"}
    SCREEN["forwardToScreen() - M117"]
    UNKNOWN["return false"]

    CD{"scansione $CD in corso?\nscanToolChangerLine()"}
    DATA --> CD -->|dump della riga| DONE0["return true"]
    CD -->|no| OK
    OK -->|sì| DONE1["return true"]
    OK -->|no| STATUS
    STATUS -->|sì| PROC_STATUS["processStatus()\naggiorna 20+ ESP3DValues"]
    STATUS -->|no| GRBL
    GRBL -->|sì| CONN["imposta connection_status='C'\nimposta server_status='C'\nrequestControllerSessionReset()\nresetStartupCommandsSent()\nresetToolChangerScan()"]
    GRBL -->|no| ERROR
    ERROR -->|sì| ERR_PROC["decodifica il codice di errore\nimposta firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    ERROR -->|no| ALARM
    ALARM -->|sì| ALM_PROC["decodifica il codice di allarme\nimposta firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    ALARM -->|no| CFG
    CFG -->|sì| CFG_PROC["analizza planner_blocks\nhoming/cycle, allow_single_axis\nreport_inches -> report_unit"]
    CFG -->|no| GC
    GC -->|sì| GC_PROC["imposta parser_state\nestrai G20/G21 -> current_unit"]
    GC -->|no| HOMED
    HOMED -->|sì| HOMED_PROC["invia '?' in tempo reale"]
    HOMED -->|no| MSGERR
    MSGERR -->|sì| MSGERR_PROC["controlla la finestra di ignoramento\nimposta firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    MSGERR -->|no| MSGMACHINE
    MSGMACHINE -->|sì| MACH_PROC["imposta board_name"]
    MSGMACHINE -->|no| MSGINFO
    MSGINFO -->|sì| INFO_PROC["estrai il nome della macchina se presente\nimposta board_name\naddMessageToHistory(INFO)"]
    MSGINFO -->|no| DIR
    DIR -->|sì| DIR_PROC["set_value_wait(firmware_file_entry)"]
    DIR -->|no| FILE
    FILE -->|sì| FILE_PROC["filtra in base alle estensioni consentite\nimposta firmware_file_entry se accettato"]
    FILE -->|no| PRB
    PRB -->|sì| PRB_PROC["imposta probe_status"]
    PRB -->|no| VER
    VER -->|sì| VER_PROC["estrai 'FluidNC vX.Y.Z'\nimposta fw_version, target_fw_info\nresetToolChangerScan()\nserver_status='C' (+ connection_status su seriale)"]
    VER -->|no| SDCARD
    SDCARD -->|sì| SD_PROC["imposta fw_has_sd='1'"]
    SDCARD -->|no| SCREEN
    SCREEN -->|corrispondenza| SCR_PROC["imposta status_bar_label (M117)"]
    SCREEN -->|nessuna corrispondenza| UNKNOWN
```

---

## Analisi del report di stato — `processStatus()`

Il formato del report di stato di FluidNC è `<State|field:value|…>`. `processStatus()` lo scompone e inserisce ogni campo decodificato in `ESP3DValues`.

```mermaid
flowchart TD
    RAW["raw: <State|MPos:x,y,z|WCO:x,y,z|FS:f,s|Ov:f,r,s|Pn:XY|Bf:b,r|SD:p,file>"]
    S1["1. State -> firmware_status\nconnection_status / server_status -> 'C'"]
    S2["2. MPos: -> position_mx/my/mz/ma/mb/mc"]
    S3["3. WPos: -> position_wx/wy/wz/wa/wb/wc"]
    S4["4. WCO: -> wco_x/y/z/a/b/c (persistente)"]
    S5["5. Calcola le posizioni mancanti\nWPos = MPos - WCO  /  MPos = WPos + WCO"]
    S6["6. FS: -> feed_rate, spindle_speed\n(oppure F: e S: separatamente)"]
    S7["7. Ov: -> feed_override, rapid_override, spindle_override"]
    S8["8. Pn: -> pin_states"]
    S9["9. A: -> accessory_states"]
    S10["10. Bf: -> buffer_blocks, buffer_bytes\n_stream_planner_blocks, _stream_rx_bytes aggiornati"]
    S11["11. SD: -> job_progress, job_filename, job_status"]
    S12["12. Ln: -> job_current_line"]
    S13["13. axis_count -> sendHomingQueries() (una volta)"]

    RAW --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8 --> S9 --> S10 --> S11 --> S12 --> S13
```

**Precisione delle posizioni (a14):** le posizioni mantengono la precisione del report del firmware: 3 decimali in mm, 4 in pollici (`report_unit` = `1`). Lo stesso vale per il WCO, poiché WPos viene calcolato da esso e un WCO arrotondato sposterebbe WPos.

**Pin (a14):** `|Pn:` viene riportato solo mentre un pin è attivo. In assenza del campo, `pin_states` viene azzerato una sola volta (non a ogni report), così l'interfaccia scarta i pin obsoleti.

**Monitoraggio del reset prima della ripresa:** vedi [Reset prima della ripresa](#reset-prima-della-ripresa-a14) di seguito.

**Persistenza del WCO:** FluidNC include `WCO:` solo in un report di stato ogni N (la maschera dei report è impostata con `$10=2`). Quando è assente, `processStatus()` ricarica gli ultimi valori di WCO memorizzati da `ESP3DValues` e li usa per derivare il tipo di posizione mancante. Questo significa che l'interfaccia ha sempre sia MPos sia WPos anche quando solo uno dei due è presente nel messaggio grezzo.

---

## `sendGcode()` — Dispatch unificato dei comandi

Tutti i comandi in uscita (sia in tempo reale sia normali) passano attraverso `sendGcode()`. Il metodo alloca un singolo `ESP3DMessage`, ne imposta la priorità, aggiunge un newline per i comandi normali (usando un buffer fisso di 256 byte sullo stack — nessuna allocazione sull'heap) e lo inoltra a `esp3dCommands.dispatch()`.

```mermaid
flowchart TD
    SG["sendGcode(data, origin, requestId, cmdType, priority)"]
    CHK_DATA{"dati non vuoti?"}
    CHK_CLIENT{"canSendData()?"}
    NEW_MSG["ESP3DClient::newMsg(origin -> stream, admin)"]
    SET_PRI["newMsgPtr->priority = priority"]
    NEWLINE{"comando normale\nmanca il newline?"}
    COPY_NL["copia nel buffer sullo stack da 256 byte\naggiunge il newline"]
    COPY_DIRECT["setDataContent diretto"]
    DISPATCH["esp3dCommands.dispatch(msg)"]

    SG --> CHK_DATA -->|sì| CHK_CLIENT
    CHK_DATA -->|no| ERR["return false"]
    CHK_CLIENT -->|sì| NEW_MSG --> SET_PRI --> NEWLINE
    CHK_CLIENT -->|no| ERR
    NEWLINE -->|sì| COPY_NL --> DISPATCH
    NEWLINE -->|no| COPY_DIRECT --> DISPATCH
```

`sendGcode()` imposta anche `msg->realtime` in base al tipo di comando che conosce, quindi l'host del gcode non deve ricalcolarlo. Il `?` realtime è un singolo byte senza newline: FluidNC non invia alcun `ok` per esso e risponde immediatamente anche in Hold (la vecchia nota sull'`ok` accumulato durante una hold non è più valida).

**Priorità rispetto al tipo di comando:**

| `cmdType` | `priority` | Caso d'uso |
|---|---|---|
| `realtime` | `normal` | interrogazione di stato `?` — rispetta l'ordine della coda |
| `realtime` | `high` | `!` feed hold, `\x85` annullamento jog — bypassa la coda dell'host |
| `normal` | `normal` | comandi G-code e `$` standard (predefinito) |
| `normal` | `high` | uso futuro (bypass host, formattazione normale) |

---

## Reset prima della ripresa (a14)

Una sequenza annullata messa in hold con `!` (ad esempio STOP durante una sonda o un cambio utensile) non deve mai ripartire con `~`. La schermata chiama `requestResetBeforeResume()` (task LVGL), che attiva uno stato atomico:

| Stato | Impostato da | Significato |
|---|---|---|
| `none` | predefinito; un soft reset inviato; il controller ha lasciato Hold in altro modo | Nulla in sospeso |
| `armed` | `requestResetBeforeResume()` | In attesa dello stato HOLD (RUN è accettato: decelerazione subito dopo `!`) |
| `hold_seen` | `processStatus()` (task RX) | Il controller è in hold |

Finché lo stato non è `none`, un avvio ciclo `~` inviato tramite `sendGcode()` viene sostituito da `gcodeHostService.resetAll()` e da un soft reset `0x18` (il controller scarta il proprio buffer, quindi la riga in corso non verrebbe mai confermata). Ogni soft reset effettivamente inviato azzera lo stato; in caso di errore di invio resta armato. Qualsiasi stato diverso da HOLD (o RUN prima della hold) lo azzera, così un flag obsoleto non può mai trasformare una ripresa successiva in un reset. Chiamanti: schermate di sonda e cambio utensile di ogni firmware CNC.

## Scansione del cambio utensile — `$CD` (a14)

`requestToolChangerScan()` (task LVGL) invia `$CD` una volta per sessione del controller per sapere se un mandrino ha un cambio utensile. Il risultato è nel valore `fw_tool_changer`:

| Valore | Significato |
|---|---|
| `?` | Sconosciuto (nessuna scansione ancora eseguita, scansione interrotta, nuova sessione) |
| `s` | Scansione in sospeso (la schermata di cambio utensile mantiene M6T disabilitato fino alla risposta; un dump richiede alcuni secondi) |
| `0` | Nessun cambio utensile |
| `1` | Un mandrino ha un `atc:` o `m6_macro:` non vuoto |

Lo stato della scansione (`idle` → `sent` → `dump_seen` → `idle`) è atomico e viene scritto da entrambi i task. Mentre è in corso, `scanToolChangerLine()` vede ogni riga per prima: le righe del dump di configurazione (`key:` / `key: value`, di primo livello o indentate) vengono consumate; l'`ok` finale termina la scansione solo dopo l'inizio del dump (un `ok` precedente appartiene a un comando precedente); `error:` o 10 s senza la fine (`TOOL_CHANGER_SCAN_TIMEOUT_MS`) restituiscono `?`, e la schermata torna quindi a rilevare il cambio utensile mancante dopo M6T. `resetToolChangerScan()` (banner, risposta a `$I`) imposta di nuovo `?`, poiché la configurazione potrebbe essere cambiata. Flusso UX: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Interfaccia del controllo di flusso

Il modulo [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) chiama i seguenti metodi a ogni controllo del gate TX. Devono restituire interi memorizzati nella cache: non è consentito alcun parsing di stringhe sul percorso critico.

| Metodo | Restituisce | Aggiornato da |
|---|---|---|
| `getStreamMaxInFlight()` | `4` (costante a tempo di compilazione) | — |
| `getStreamPlannerBlocksFree()` | `_stream_planner_blocks` (uint8_t) | `processStatus()` tramite il campo `|Bf:|` |
| `getStreamRxBytesFree()` | `_stream_rx_bytes` (uint16_t) | `processStatus()` tramite il campo `|Bf:|` |
| `getStreamRxBufferSize()` | `256` (lunghezza massima di riga di FluidNC) | — |

`|Bf:b,r|` viene limitato prima della riduzione al tipo più piccolo: un valore non valido > 255 o > 65535 viene limitato al massimo del tipo invece di andare in overflow.

---

## Cronologia dei messaggi

Il buffer circolare accumula le righe `[MSG:ERR:]` e `[MSG:INFO:]` ricevute dal firmware. Viene consumato da [firmware_status_screen](firmware_status.md) tramite `getMessageHistory()`.

```mermaid
sequenceDiagram
    participant RX as Task Gcode Host (percorso RX)
    participant H as esp3dGcodeHandler
    participant EV as ESP3DValues
    participant UI as firmware_status_screen (task LVGL)

    RX->>H: processCommand("[MSG:ERR:Homing fail]")
    H->>H: addMessageToHistory(ERR, "Homing fail")\n_message_history.push_back()\nbuffer circolare: pop_front se > 30
    H->>EV: set_value(message_history, "Homing fail")
    EV->>UI: callback di sottoscrizione (task LVGL)
    UI->>H: getMessageHistory() - restituisce una copia istantanea sotto mutex
    UI->>UI: nuovo rendering dell'elenco dei messaggi
```

**Sicurezza del thread:** `_message_history` è protetto da `_message_history_mutex`. `addMessageToHistory()` blocca il mutex per la mutazione della deque, poi lo rilascia prima di chiamare `set_value()` (che acquisisce il mutex di `ESP3DValues`) per prevenire deadlock dovuti all'ordine di acquisizione dei lock. `getMessageHistory()` restituisce uno snapshot `std::vector`: i chiamanti non iterano mai la deque attiva.

**Memoria esaurita (a14):** la costruzione della stringa del messaggio e il suo inserimento nella deque sono racchiusi in `try` / `catch (std::bad_alloc)`. In caso di OOM nel task RX il messaggio viene scartato e la cronologia precedente viene mantenuta, con un log di errore che indica l'heap libero e il blocco libero più grande, invece di `abort()` che resetta la scheda.

---

## Tabelle dei codici di errore e di allarme

FluidNC riporta gli errori come `error:N` e gli allarmi come `ALARM:N`. `processCommand()` converte i codici numerici in brevi testi in inglese tramite `fluidnc_error_text()` e `fluidnc_alarm_text()` (funzioni statiche con visibilità di file, non esportate).

**Codici di errore (selezionati):**

| Codice | Testo |
|---|---|
| 1 | Lettera del comando attesa |
| 8 | Il comando richiede lo stato di inattività |
| 9 | Blocco G-code |
| 60 | Impossibile montare il dispositivo |
| 110 | Autenticazione non riuscita |
| 130 | Jog annullato |
| 152 | Configurazione non valida |

**Codici di allarme:**

| Codice | Testo |
|---|---|
| 1 | Limite hardware attivato |
| 3 | Reset durante il movimento |
| 4 | Sonda non riuscita (stato iniziale) |
| 6 | Homing non riuscito (reset) |
| 9 | Homing non riuscito (nessun fine corsa) |
| 14 | Non referenziato |

Le tabelle complete sono nel file `.cpp`. I codici non riconosciuti ricadono su `"Unknown error"` / `"Unknown alarm"`.

---

## Utilità per lo stato del parser (statiche)

Questi helper analizzano la stringa di stato modale `[GC:]` ricevuta dopo `$G`. Sono metodi statici utilizzabili da qualsiasi schermata dell'interfaccia FluidNC senza richiedere un'istanza dell'handler.

### `parseMCodes(gc_state)`

Restituisce una bitmask `uint8_t` dei codici M attivi. Da usare con `is_mcode_set()`.

```cpp
const char* ps = esp3dXValues.get_value(ESP3DValuesIndex::parser_state);
uint8_t m = ESP3DGCodeHandlerService::parseMCodes(ps);
bool spindle_on = ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M3)
               || ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M4);
```

### `extractWCS(parser_state)`

Restituisce un puntatore a un buffer statico di 4 byte (`"G54"` … `"G59"`, `"G28"`, `"G30"`, `"G92"`). Il valore predefinito è `"G54"` se non viene trovato. Vince l'ultimo G-code corrispondente (gestisce i casi limite in cui lo stato del parser elenca più codici WCS).

### `extractValue(parser_state, prefix)`

Restituisce un puntatore a un buffer statico di 12 byte contenente il valore numerico che segue il carattere di prefisso indicato (`'F'` per l'avanzamento, `'S'` per la velocità del mandrino, `'T'` per il numero dell'utensile). Restituisce `"0"` se non viene trovato.

> **Avviso sul buffer statico:** tutte e tre le funzioni helper scrivono in un unico buffer `static char`. Non sono rientranti e devono essere chiamate solo dal task LVGL (Core 1).

---

## `runMacroFile()`

FluidNC ha una scheda SD residente nel firmware. Le macro memorizzate su di essa vengono eseguite inviando `$SD/Run=<absolute_path>`. Questo si contrappone a grbl (nessuna SD nel firmware: le macro vengono trasmesse dalla SD della pulsantiera tramite l'host gcode) e a grblHAL (modello simile con SD nel firmware).

```cpp
bool ESP3DGCodeHandlerService::runMacroFile(const std::string& absolute_macro_path) {
    std::string command = "$SD/Run=" + absolute_macro_path;
    return sendGcode(command.c_str(), ESP3DClientType::system, {.id = 0},
                     ESP3DCommandType::normal);
}
```

Chiamato da [fluidnc_module_files](fluidnc_module_files.md) quando l'utente conferma il lancio di un job dalla schermata dei file.

---

## Impostazioni di destinazione (a14)

`main/target/cnc/fluidnc/esp3d_target_settings_defs.inc` ha aggiunto queste impostazioni NVS (sezione INI `[pendant]`):

| Impostazione | Chiave NVS | Predefinito | Ruolo |
|---|---|---|---|
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | `0` | L'elenco delle impostazioni mostra le impostazioni di jog di tutte le 6 assi (`1`) o solo di quelle rilevate (`0`; 3 se non ancora collegato) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | `0` | `1`: i passi di jog e le velocità di avanzamento, insieme alle loro etichette, seguono l'unità di report (`$13` / `report_inches`) invece di G20/G21, e ogni `$J` porta quella parola di unità (`$J=G21G91…` / `$J=G20G91…`). La sonda segue la stessa unità (etichetta "Comandi nell'unità di posizione"); la sua parola di unità è modale, quindi l'unità di lavoro e la modalità di distanza vengono ripristinate dopo una sonda riuscita. `0`: classico, nessuna parola di unità sugli assi lineari. Gli assi rotativi ricevono sempre `G21` |
| `esp3d_x/y/z_probe_params` | `tgt_prb_x/y/z` | `mm;0;30;5;300;in;0;1.2;0.2;12` (Z: `mm;10;-50;3;200;in;0.4;-2;0.12;8`) | Sonda per asse `offset;max_travel;retract;feed_rate`, una sezione per unità di lavoro, modificabile solo dalla schermata della sonda |
| `esp3d_a/b/c_probe_params` | `tgt_prb_a/b/c` | `0;360;10;100` | Assi rotativi: gradi, nessuna sezione di unità |
| `esp3d_jog_wheel_sensitivity` | `jog_wheel_sens` | `0` | Solo `ESP3D_HARDWARE_ENCODER_FEATURE`. `0` = jog classico con la manovella; `1`–`100` = l'avanzamento segue la velocità della manovella, passo successivo sopra una soglia di velocità (vedi [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)) |

Gli elenchi dei passi di jog e delle velocità di avanzamento hanno ora una sezione per unità di lavoro, ad esempio `mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4` e `mm;100;500;1000;2000;5000;in;4;20;40;80;200` (vedi [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)). Logica completa delle unità: [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

---

## `ESP3DValues` scritti da questo modulo

`processStatus()` e `processCommand()` insieme scrivono i valori seguenti. Tutte le schermate dell'interfaccia a valle si sottoscrivono a questi valori tramite `esp3dXValues.subscribe()`.

| `ESP3DValuesIndex` | Scritto quando | Campo di origine |
|---|---|---|
| `firmware_status` | Ogni report di stato | `<State>` |
| `connection_status` | Su `<…>`, banner `Grbl …[FluidNC` o risposta a `$I` su un link seriale / UART Ext | — |
| `server_status` | Su `<…>`, banner `Grbl …[FluidNC` o risposta a `$I` | — |
| `report_unit` | Risposta a `$/report_inches=` | `0` mm, `1` pollice |
| `fw_tool_changer` | Scansione `$CD` | `?`, `s`, `0`, `1` |
| `position_mx/my/mz/ma/mb/mc` | Report di stato | `MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | Report di stato | `WPos:` o calcolato |
| `wco_x/y/z/a/b/c` | Report di stato (quando `WCO:` è presente) | `WCO:` |
| `axis_count` | Primo report di stato con le posizioni | derivato |
| `feed_rate` | Report di stato | `FS:` o `F:` |
| `spindle_speed` | Report di stato | `FS:` o `S:` |
| `feed_override` | Report di stato | campo 0 di `Ov:` |
| `rapid_override` | Report di stato | campo 1 di `Ov:` |
| `spindle_override` | Report di stato | campo 2 di `Ov:` |
| `pin_states` | Report di stato | `Pn:` |
| `accessory_states` | Report di stato | `A:` |
| `buffer_blocks` | Report di stato | campo 0 di `Bf:` |
| `buffer_bytes` | Report di stato | campo 1 di `Bf:` |
| `job_progress` | Report di stato | percentuale di `SD:` |
| `job_filename` | Report di stato | nome file di `SD:` (rimuove il prefisso `/sd/`) |
| `job_status` | Report di stato | derivato dal progresso SD |
| `job_current_line` | Report di stato | `Ln:` |
| `parser_state` | Risposta a `[GC:]` | stringa completa pulita |
| `current_unit` | Risposta a `[GC:]` | G20=pollice(`"1"`), G21=mm(`"0"`) |
| `probe_status` | Risposta a `[PRB:]` | `x,y,z:success` |
| `fw_version` | Risposta a `[VER:]` | `FluidNC vX.Y.Z` |
| `target_fw_info` | Risposta a `[VER:]` | uguale a `fw_version` |
| `fw_has_sd` | Risposta a `/SDCARD:` | `"1"` |
| `board_name` | `[MSG:Machine:]` / `[MSG:INFO:Machine …]` | stringa del nome della macchina |
| `last_error_status` | `error:N` / `ALARM:N` / `[MSG:ERR:]` | testo dell'errore |
| `firmware_file_entry` | `[DIR:]`, `[FILE:]`, `[/sd/]` / `[/sd ]` (marcatore di fine: le versioni più vecchie di FluidNC inviano `[/sd/ Free:…]`, quelle recenti `[/sd Free:…]`) | riga firmware grezza, con `set_value_wait()` |
| `planner_blocks` | Risposta a `$/planner_blocks=N` | stringa del valore |
| `homing_cycle_x/y/z/a/b/c` | Risposta a `$/axes/x/homing/cycle` | `"0"` / `"1"` |
| `homing_single_x/y/z/a/b/c` | `$/axes/x/homing/allow_single_axis` | `"0"` / `"1"` |
| `message_history` | `[MSG:ERR:]` / `[MSG:INFO:]` | solo innesco della notifica |
| `status_bar_label` | Comando `M117` | testo del messaggio |

---

## Moduli equivalenti

L'interfaccia del gestore è identica in tutti e tre i target CNC. Le differenze specifiche del firmware sono isolate in ciascun `esp3d_gcode_handler_service.cpp`.

| Modulo | Directory | Firmware | Modello SD |
|---|---|---|---|
| `cnc_fluidnc` *(questo modulo)* | `main/target/cnc/fluidnc/` | FluidNC | SD del firmware — `$SD/Run=` |
| `cnc_grbl` | `main/target/cnc/grbl/` | grbl | Nessun SD del firmware — streaming dalla pulsantiera |
| `cnc_grblhal` | `main/target/cnc/grblhal/` | grblHAL | SD del firmware — comando di esecuzione del firmware |

---

## Dipendenze

| Dipendenza | Ruolo |
|---|---|
| [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Chiama `getType()`, `processCommand()`, `hasAck()`, `sendStartupCommands()`, i getter del controllo del flusso |
| [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Legge `_stream_planner_blocks` / `_stream_rx_bytes` per il gating TX |
| [ESP3DValues](values.md) | Sistema di valori osservabili — riceve tutto lo stato del firmware analizzato |
| [ESP3DCommands](esp3d_core.md) | Guardia `canSendData()`; `dispatch()` per i messaggi in uscita |
| [ESP3DSettings](esp3d_core.md) | Legge `esp3d_polling_interval` e `esp3d_files_extensions` da NVS |
| [fluidnc_module_files](fluidnc_module_files.md) | Chiama `runMacroFile()` per il lancio di un job da SD |
| [firmware_status_screen](firmware_status.md) | Consuma `getMessageHistory()` |
| [Schermate dei moduli fluidnc](fluidnc_module.md) | Si sottoscrivono ai valori scritti da questo modulo |

---

## Vincoli principali

- **Solo il task host per le mutazioni.** `_startup_commands_phase`, `_homing_query_*` e `applyStartupReset()` vengono scritti esclusivamente nel task host gcode. `resetStartupCommandsSent()` è l'unico metodo sicuro da chiamare dagli altri task (incrementa solo un `std::atomic`).
- **Nessun blocco in `handle()`.** `sendStartupCommands()` e `tickHomingQueries()` inviano un comando per chiamata e restituiscono immediatamente: non entrano mai in loop di attesa né attendono una risposta.
- **Nessuna allocazione sull'heap nel percorso critico di `sendGcode()`.** Il buffer che aggiunge il newline è un array di 256 byte sullo stack. I comandi più lunghi di 254 byte vengono rifiutati con un log di errore.
- **`_stream_planner_blocks` / `_stream_rx_bytes` sono solo una cache.** Aggiornati da `|Bf:|` in `processStatus()` e letti da `gcodeHostFlowCanSendLine()` senza analisi della stringa.
- **Il mutex della cronologia dei messaggi non deve essere tenuto quando si chiama `set_value()`.** `addMessageToHistory()` rilascia sempre `_message_history_mutex` prima di notificare `ESP3DValues`, per evitare un deadlock da ordine di acquisizione dei lock con il mutex interno di `ESP3DValues`.
- **I buffer statici del parser non sono rientranti.** `extractWCS()`, `extractValue()` e `parseMCodes()` scrivono in buffer `static char`. Devono essere chiamati solo dal task LVGL (Core 1) o in un contesto a thread singolo.


## Documenti di progettazione (repository)

- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
