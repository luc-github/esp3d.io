---
title: "Modulo cnc_grblhal"
---

# Modulo cnc_grblhal

## Introduzione

Il modulo `cnc_grblhal` è l'implementazione specifica di grblHAL del livello di integrazione del firmware CNC. Fornisce una comunicazione bidirezionale completa con un controller [grblHAL](https://github.com/grblHAL): analizza i suoi report di stato e le risposte tra parentesi quadre, gestisce la sequenza di avvio multifase, implementa la macchina a stati del controllo degli accessi basato su token MPG e aggiorna il sistema di valori osservabili, così che l'interfaccia reagisca in tempo reale.

Questo è uno dei tre target di firmware CNC del progetto (`cnc_grbl`, `cnc_fluidnc` e **`cnc_grblhal`**). Tutti e tre condividono la stessa interfaccia astratta dichiarata nello stub `none_target` e sono utilizzati in modo identico dal motore di streaming dell'[host GCode](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) e dalle schermate dell'interfaccia di `grblhal_module`.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Livello di trasporto"
        SERIAL[Seriale / USB-seriale]
        BT[Bluetooth SPP / BLE]
        TCP[Client socket]
        WS[Client WebSocket]
    end

    subgraph "Piattaforma principale
        CMD[ESP3DCommands\ndispatch / canSendData]
        VALUES[ESP3DValues\nstato osservabile]
        SETTINGS[ESP3DSettings\nconfigurazione NVS]
        GCODE_HOST[GCode Host Service\nmotore di streaming]
    end

    subgraph "cnc_grblhal Modulo
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
        MPG[Macchina a stati MPG\nDISCONNECTED → UNKNOWN\n→ PASSIVE → ACTIVE]
        STARTUP[Sequenza di avvio\nFasi 0-9]
        PARSER[Parser del protocollo\nprocessStatus / processCommand\ngetType]
        HOMING[Query di homing\n$22 / $44-$49]
        HISTORY[Cronologia dei messaggi\ndecima protetto da pthread-mutex]
    end

    subgraph "Schermate dell'interfaccia grblHAL"
        STATUS_SCR[Schermata di stato]
        JOG_SCR[Schermata jog]
        FILES_SCR[Schermata file]
        PROBE_SCR[Schermata sonda]
        TOOL_SCR[Schermata cambio utensile]
        FW_STATUS[Schermata stato firmware]
    end

    SERIAL & BT & TCP & WS -->|byte grezzi| CMD
    CMD -->|dati in ingresso| HANDLER
    HANDLER -->|dati classificati| PARSER
    PARSER -->|set_value| VALUES
    VALUES -->|sottoscrizioni| STATUS_SCR & JOG_SCR & FILES_SCR & PROBE_SCR & TOOL_SCR & FW_STATUS
    HANDLER -->|messaggi smistati| CMD
    CMD -->|dati in uscita| SERIAL & BT & TCP & WS
    SETTINGS -->|polling interval\nMPG enabled flag| HANDLER
    GCODE_HOST -->|chiamate a sendGcode| HANDLER
    HANDLER -->|metriche del controllo di flusso| GCODE_HOST
    HANDLER --> MPG
    HANDLER --> STARTUP
    HANDLER --> HOMING
    HANDLER --> HISTORY
```

---

## Struttura del modulo

```
main/target/cnc/grblhal/
├── esp3d_gcode_handler_service.h   — class definition, enums, realtime command constants
└── esp3d_gcode_handler_service.cpp — full implementation
```

Il modulo espone un singolo singleton globale:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

---

## Concetti chiave

### 1. Protocollo grblHAL

grblHAL estende il classico protocollo di testo GRBL con token di risposta aggiuntivi, byte di comando realtime e blocchi di informazioni racchiusi tra parentesi quadre.

#### Report di stato

Emessi come `<State|field1:val1|field2:val2|...>` — attivati da `?` (poll) o automaticamente quando il report automatico (`$481`) è abilitato.

| Campo | Esempio | Descrizione |
|-------|---------|-------------|
| State | `<Idle` | Stato della macchina: Idle, Run, Hold, Jog, Alarm, … |
| `MPos:` | `MPos:0.000,0.000,0.000` | Posizione della macchina (fino a 6 assi) |
| `WPos:` | `WPos:0.000,0.000,0.000` | Posizione di lavoro (fino a 6 assi) |
| `WCO:` | `WCO:0.000,0.000,0.000` | Offset delle coordinate di lavoro |
| `FS:` | `FS:500,0` | Avanzamento e velocità del mandrino |
| `Ov:` | `Ov:100,100,100` | Override di avanzamento / rapido / mandrino (%) |
| `Pn:` | `Pn:XY` | Pin di ingresso attivi |
| `A:` | `A:FM` | Stati degli accessori |
| `Bf:` | `Bf:35,1024` | Buffer: blocchi del planner liberi, byte RX liberi |
| `SD:` | `SD:50.5,file.nc` | Avanzamento del job SD e nome del file |
| `Ln:` | `Ln:1500` | Numero della riga attualmente in esecuzione |
| `H:` | `H:1,7` | Stato di homing e bitmask degli assi |
| `TLR:` | `TLR:0` | Flag di impostazione del riferimento della lunghezza utensile |
| `MPG:` | `MPG:1` | Stato del token MPG (specifico di grblHAL) |
| `AR:` | `AR:200` | Intervallo del report automatico in ms |

#### Risposte tra parentesi quadre

| Pattern | Descrizione |
|---------|-------------|
| `[VER:...]` | Versione del firmware da `$I` |
| `[OPT:flags,blocks,bytes]` | Opzioni di build e dimensioni dei buffer da `$I` |
| `[AXS:N:names]` | Numero di assi e stringa dei nomi da `$I` |
| `[BOARD:...]` | Nome della scheda da `$I` |
| `[NEWOPT:...]` | Opzioni estese — tag `MPG` e `SD` analizzati |
| `[GC:...]` | Stato del parser da `$G` |
| `[PRB:...]` | Risultato della sonda |
| `[FILE:...]` | Voce di file SD dall'elenco piatto di `$F` |
| `[MSG:ERR:...]` | Messaggio di errore del firmware |
| `[MSG:INFO:...]` | Messaggio informativo del firmware |
| `[MSG:Pgm End]` | Notifica di fine programma |
| `[MSG:Homed...]` | Notifica di homing completato |

#### Codici di errore e di allarme

grblHAL utilizza codici numerici: `error:N` (codici 1–88, 253) e `ALARM:N` (codici 1–21). Il modulo mantiene tabelle di ricerca interne (`grblhal_error_text` / `grblhal_alarm_text`) e formatta sia uno stato compatto (ad esempio `"ERROR:3"`) sia una descrizione leggibile per l'interfaccia.

---

### 2. Costanti dei comandi realtime

Tutti i comandi realtime di un singolo byte sono definiti come costanti stringa nell'header. Ignorano il flow-control e non richiedono mai un newline né una conferma `ok`.

#### Comandi realtime GRBL standard

| Costante | Byte | Scopo |
|----------|------|---------|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Richiesta del report di stato |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Feed hold |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Avvio del ciclo / ripresa |
| `GRBL_RT_SOFT_RESET` | `0x18` | Soft reset Ctrl-X |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Toggle della porta di sicurezza |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Annullamento del jog |
| `GRBL_RT_FEED_100_PERCENT`…`GRBL_RT_SPINDLE_STOP` | `0x90`–`0x9E` | Override di avanzamento / mandrino |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Toggle del refrigerante in modalità flood |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Toggle del refrigerante a nebbia |

#### Comandi realtime specifici di grblHAL

| Costante | Byte | Scopo |
|----------|------|---------|
| `GRBLHAL_RT_STATUS_REPORT_ALL` | `0x87` | Report di stato completo, inclusi `\|MPG:` e `\|AR:` |
| `GRBLHAL_RT_MPG_MODE_TOGGLE` | `0x8B` | Toggle del token MPG (**toggle — non una query**) |
| `GRBLHAL_RT_AUTO_REPORTING_TOGGLE` | `0x8C` | Toggle del report automatico (**toggle — non una query**) |
| `GRBLHAL_RT_TOOL_ACK` | `0xA3` | Conferma del cambio utensile (flusso M6) — inviata automaticamente da `processStatus()` a ogni ingresso nello stato Tool, solo quando la pulsantiera può inviare (MPG ACTIVE o MPG disabilitato) |

> ⚠️ **Semantica del toggle**: `0x8B` e `0x8C` sono toggle, non comandi di impostazione/azzerramento. Il modulo legge lo stato corrente tramite `0x87` prima di inviare uno qualsiasi dei due, per evitare di invertire accidentalmente lo stato configurato del controller.

---

### 3. Macchina a stati MPG

grblHAL supporta la modalità MPG (Manual Pulse Generator) in cui più mittenti condividono il bus seriale. Solo il mittente che detiene il **token** (`|MPG:1`) può inviare comandi normali (non realtime). Il modulo implementa una macchina a quattro stati per negoziare e mantenere il token.

#### Stati

| Stato | Valore di `server_status` | Significato |
|-------|-----------------------|---------|
| `DISCONNECTED` | `"?"` | Nessuna connessione di trasporto |
| `UNKNOWN` | `"T"` | Trasporto connesso; stato del token MPG non ancora determinato |
| `PASSIVE` | `"R"` | Token detenuto da un altro mittente; acquisizione in corso |
| `ACTIVE` | `"C"` | Token detenuto da questa pulsantiera; controllo completo |

> Per i trasporti non MPG (Socket Client, WebSocket, BT BLE), l'acquisizione del token è soppressa — la pulsantiera viene trattata come unico mittente ed entra direttamente in `ACTIVE`.

#### Transizioni di stato

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED

    DISCONNECTED --> UNKNOWN : Il transport si connette\n(resetStartupCommandsSent)

    UNKNOWN --> PASSIVE : Ricevuto MPG:1 (un altro mittente detiene il token)\no ricevuto MPG:0 (modalità MPG presente)
    UNKNOWN --> ACTIVE : Nessun campo MPG in UNKNOWN\n(nessuna modalità MPG / unico mittente)
    UNKNOWN --> DISCONNECTED : Timeout di 2000ms senza risposta

    PASSIVE --> ACTIVE : Ricevuto MPG:1 dopo l'invio di 0x8B\n(token acquisito)
    PASSIVE --> UNKNOWN : watchdog senza risposta\nmax(300ms, 3x intervallo di segnalazione)

    ACTIVE --> PASSIVE : Ricevuto MPG:0\n(token perso)
    ACTIVE --> UNKNOWN : watchdog senza risposta\nmax(300ms, 3x intervallo di segnalazione)
```

#### Acquisizione del token (stato PASSIVO)

Mentre ci si trova in `PASSIVE`, `_tickMpgStateMachine()` invia `0x8B` ogni **300 ms** finché non viene osservato `|MPG:1` in un report di stato in ingresso. Il watchdog torna a `UNKNOWN` se non viene ricevuta alcuna risposta per `max(300 ms, 3 × reporting interval)` (a14: 300 ms fissi scattavano tra due report `<…>` quando l'intervallo di report era pari o superiore a 500 ms, rieseguendo in loop la sequenza di avvio e inviando di nuovo `$I` a ogni ciclo; `esp3d_polling_interval_ms` viene mantenuto aggiornato da `updateReportingInterval()`). Ogni riga ricevuta conta come risposta: `processCommand()` aggiorna `_mpg_last_response` per qualsiasi riga, non solo per i report `<…>` (2026-12-02: i report in coda dietro la risposta `$I` di ~20 righe facevano scattare il watchdog a ogni connessione, rieseguendo in loop la sequenza di avvio — stato bloccato su "connecting"). In `ACTIVE`, quando non viene ricevuta alcuna riga per metà del ritardo del watchdog, `_tickMpgStateMachine()` invia un `?` di keep-alive (`sendPingCommand()`, limitato da `_mpg_ping_ts`), quindi il watchdog scatta solo se il controller non risponde nemmeno a una query diretta — necessario quando l'auto-report è disattivato (`$481=0`) o durante l'homing.

```mermaid
sequenceDiagram
    participant Pendant
    participant grblHAL

    Pendant->>grblHAL: 0x87 (report completo dello stato)
    grblHAL-->>Pendant: <Idle|MPos:...|MPG:0>
    Note over Pendant: PASSIVE entrato, timer di acquisizione reimpostato

    loop ogni 300ms fino a MPG:1
        Pendant->>grblHAL: 0x8B (alternanza del token MPG)
        grblHAL-->>Pendant: <Idle|MPos:...|MPG:1>
        Note over Pendant: ACTIVE entrato
    end
```

#### Gate dei comandi normali

Tutti i comandi normali (non realtime) passano attraverso `canSendNormalCommand()`:

```cpp
bool canSendNormalCommand() const {
    if (!_mpg_enabled) { return true; }      // MPG disabled → always allow
    return _mpg_state == MpgState::ACTIVE;   // MPG enabled → token required
}
```

I comandi di sicurezza (`?`, `0x18`, `!`, `~`, `0x85`) ignorano sempre il gate indipendentemente dallo stato MPG.

**Notifica dello stato MPG:** mentre è in `ACTIVE` con il token detenuto (ultimo `|MPG:` = `1`), `_tickMpgStateMachine()` invia `0x87` ogni `GRBLHAL_MPG_NOTIFY_INTERVAL_MS` (5 s), tranne durante l'homing. grblHAL trasmette in broadcast i report di stato a ogni connessione, quindi i client del flusso principale (ESP3D, WebUI), che non possono interrogare mentre `MPG:1`, vedono `|MPG:1`. Vedi `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.

**Presa all'input dell'utente:** l'handler è un subscriber non-UI dell'activity manager (`_onActivityEvent()`, registrato in `begin()`). Un input dell'utente (non un cambio di stato della connessione) imposta `_user_activity`; `_tickMpgStateMachine()` quindi riprende un token restituito (`takeMpgToken()`), oppure riavvia il ritardo di rilascio da inattività mentre il token è detenuto. `releaseMpgToken()` scarta un input in sospeso (la pressione del pulsante di restituzione del token stessa). Mentre il token non è detenuto, il testo di stato è "Read-only, stop OK" (etichetta 96): i comandi realtime funzionano comunque.

---

### 4. Sequenza di avvio multifase

A ogni nuova connessione di trasporto l'handler esegue un avvio a fasi per identificare il controller, configurare l'auto-reporting e interrogare le impostazioni di homing. La sequenza è resiliente sia ai trasporti seriali (nessun messaggio di benvenuto all'apertura della porta) sia a quelli TCP/BT (messaggio di benvenuto alla connessione).

```mermaid
flowchart TD
    START([Nuova connessione di trasporto]) --> P0

    P0{Fase 0\nRileva il tipo di trasporto}
    P0 -->|Seriale/USB-seriale/USB CDC| P0S[Imposta stato C\nInvia 0x87 → Fase 7]
    P0 -->|TCP/BT + MPG OFF| P0N[Invia 0x87 → Fase 7]
    P0 -->|TCP/BT + MPG ON| P0M[Entra in UNKNOWN\nAscolto 400ms → Fase 1]

    P0M --> P1{Fase 1\n400ms scaduti?}
    P1 -->|Stato definito PASSIVE/ACTIVE| P8
    P1 -->|Ancora UNKNOWN| P1S[Invia 0x87 → Fase 2]

    P1S --> P2{Fase 2\nAttendi la stabilizzazione dello stato MPG}
    P2 -->|Stabilizzato| P8

    P7{Fase 7\nAttendi il campo AR\no timeout 500ms}
    P0S & P0N --> P7
    P7 --> P3

    P8{Fase 8 - MPG ON\nAttendi lo stato ACTIVE}
    P8 -->|Non ancora ACTIVE| P8
    P8 -->|ACTIVE, AR sconosciuto| P7
    P8 -->|ACTIVE, AR noto| P3

    P3[Fase 3\nInvia $I] --> P4{Fase 4\nAttendi la risposta: AXS}
    P4 --> P5{Fase 5\nNumero di assi ≤ 3?}
    P5 -->|Sì - salta $376| P9
    P5 -->|No - invia $376| P6{Fase 6\nAttendere la risposta $376}
    P6 --> P9
    P9[Fase 9\nInviare $G + $13\nSegna avvio completato\nupdateReportingInterval]
    P9 --> DONE([Avvio completato])
```

#### Riepilogo delle fasi

| Fase | Azione | Segnale di completamento |
|-------|--------|-------------------|
| 0 | Rileva il trasporto; invia `0x87` o entra nella finestra di ascolto MPG | Immediato |
| 1 | (MPG) Attendi la finestra di ascolto di 400 ms | `_mpg_state_ts` scaduto |
| 2 | (MPG) Attendi che lo stato MPG si stabilizzi dopo `0x87` | `_mpg_state != UNKNOWN` |
| 7 | Attendi il campo `\|AR:` nel report di stato completo | `_ar_status_known` o timeout di 500 ms |
| 8 | (MPG) Attendi lo stato `ACTIVE` prima delle query con token | `_mpg_state == ACTIVE` |
| 3 | Invia `$I` | Immediato |
| 4 | Attendi la risposta `[AXS:]` | `_fw_info_received` |
| 5 | Invia `$376` (modalità asse) se ci sono più di 3 assi, altrimenti salta | Immediato |
| 6 | Attendi la risposta di `$376` | `_axis_mode_received` |
| 9 | Invia `$G` e `$13` (unità di report); segna l'avvio come completo; configura `$481` | Immediato |

**Modifiche di a14:**

- `handle()` applica prima un reset pendente della sessione del controller (`gcodeHostService.consumeControllerSessionReset()`) prima che qualsiasi comando di avvio del tick venga messo in coda, così la purga non scarta mai la sequenza riavviata. Il messaggio di benvenuto (nuova sessione del controller: il controller ha scartato il proprio buffer) chiama `gcodeHostService.requestControllerSessionReset()` prima del replay di avvio; vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- Il trasporto del dispositivo USB CDC (`usb_cdc_device`) viene gestito come seriale / seriale USB: grblHAL è già in esecuzione, nessun messaggio di benvenuto all'apertura della porta.
- `$13` (risposta a `$13=` → `report_unit`, `0` mm / `1` inch) indica l'unità delle posizioni nei report di stato, indipendentemente da G20/G21. Il G-code in uscita non viene analizzato: l'interfaccia web invia di nuovo `$G` dopo i propri comandi modal e quando si apre la schermata di jog.

---

### 5. Configurazione dei report automatici

grblHAL può emettere report di stato automaticamente a un intervallo fisso (`$481`, in ms) senza richiedere poll `?` espliciti. Il modulo legge e scrive questa impostazione tramite `updateReportingInterval()`.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: Fase 7: invia 0x87 per apprendere lo stato AR
    Handler->>grblHAL: 0x87
    grblHAL-->>Handler: <Idle|...|AR:200>
    Note over Handler: _auto_reporting_active = true

    Note over Handler: Fase 9 completata - configura la segnalazione
    Handler->>grblHAL: $481=200
    Note over Handler: AR già attivo → salta la commutazione 0x8C

    alt AR era disattivato
        Handler->>grblHAL: 0x8C (commutazione di abilitazione)
        Note over Handler: _auto_reporting_active = true
    end
```

> Se l'impostazione NVS dell'intervallo di polling è `0`, il modulo non tocca `$481` o `0x8C` — la configurazione NVS del controller stesso è autorevole.

Quando `|Bf:` manca nei report, il modulo invia una volta `$10=2` (prima era `$10=3`; one-shot, di nuovo consentito dopo un reset del controller): WPos più il buffer. I valori riportati sono arrotondati a 3 decimali, quindi WPos calcolato come MPos − WCO può differire di 0.001 (per esempio subito dopo `G92 X0`); la posizione di lavoro viene riportata esattamente e MPos viene calcolato (WPos + WCO). Il valore effettivamente inviato è `$10=4098` = 2 + bit 12 (4096, "riporta durante il homing").

Report durante il homing: la sequenza di query di homing termina con una query `$10`; se nella risposta il bit 12 (`GRBLHAL_REPORT_WHEN_HOMING_BIT`) è a zero, il modulo scrive `$10=V|4096` (gli altri bit vengono mantenuti). Senza di esso grblHAL invia un report forzato all'ingresso in `Home`, poi non risponde né a `?` né all'auto-report fino alla fine del ciclo. L'impostazione del timeout di homing (`esp3d_homing_timeout`) resta necessaria: `$H` stesso viene confermato solo alla fine del ciclo ed è il fallback se la scrittura di `$10` viene rifiutata.

---

### 6. Pipeline dei comandi (`sendGcode`)

`sendGcode()` è il punto di ingresso unico per tutti i dati in uscita. Applica il gating dei token MPG, costruisce un `ESP3DMessage` e lo invia tramite `ESP3DCommands`.

```mermaid
flowchart LR
    CALLER([Chiamante]) --> SG[sendGcode]

    SG -->|cmdType realtime| BYPASS[Bypass del gate MPG]
    SG -->|cmdType normale| GATE{canSendNormalCommand?}
    GATE -->|No| BLOCK([Bloccato - return false])
    GATE -->|Sì| BYPASS

    BYPASS --> NEWLINE{Richiede newline?}
    NEWLINE -->|Sì - usa il buffer nello stack| BUF[Copia nel buffer\nnello stack da 256 byte + newline]
    NEWLINE -->|No| DIRECT[Usa i dati direttamente]

    BUF & DIRECT --> MSG[Crea ESP3DMessage\nimposta priority, request_id]
    MSG --> DISPATCH[esp3dCommands.dispatch]
    DISPATCH --> TRANSPORT([Trasporto attivo])
```

**Vincolo del buffer**: Il buffer dello stack è fisso a 256 byte (`kSendBufferSize`). I comandi che superano i 254 byte di payload vengono rifiutati — ben oltre la lunghezza realistica di qualsiasi comando della pulsantiera.

---

### 7. Classificazione dei dati in ingresso (`getType`)

Ogni riga ricevuta da grblHAL viene classificata prima dell'instradamento:

```mermaid
flowchart TD
    DATA([Riga in ingresso]) --> EMPTY{Vuota / solo spazi?}
    EMPTY -->|Sì| T_EMPTY[empty_line]
    EMPTY -->|No| STATUS{Inizia con < e finisce con >?}
    STATUS -->|Sì| T_RESPONSE[response]
    STATUS -->|No| ACK{'ok' ancorato?}
    ACK -->|Sì| T_ACK[ack]
    ACK -->|No| COMMENT{"Prefisso ; # o (?"}
    COMMENT -->|Sì| T_COMMENT[commento]
    COMMENT -->|No| GCODE{M/G/T + sequenza di cifre?}
    GCODE -->|Corrispondenza di emergenza| T_EMERGENCY[emergency_command]
    GCODE -->|Normale| T_GCODE[gcode]
    GCODE -->|No| DOLLAR{Prefisso $?}
    DOLLAR -->|Sì| T_ESP[esp_command]
    DOLLAR -->|No| RT{Tempo reale a singolo byte?}
    RT -->|Sì| T_GCODE2[gcode]
    RT -->|No| ERROR{Prefisso error: o ALARM:?}
    ERROR -->|Sì| T_ERROR[error]
    ERROR -->|No| BRACKETED{Token tra parentesi noto?}
    BRACKETED -->|Sì| T_RESPONSE2[risposta]
    BRACKETED -->|No| T_UNKNOWN[sconosciuto]
```

> **Ancoraggio di `ok`**: Il controllo richiede `ok` in posizione 0, seguito da uno spazio vuoto o da un carattere nullo. Una corrispondenza di sottostringa classificherebbe erroneamente come conferme i nomi di file contenenti "ok", corrompendo i crediti del flow-control dello streaming.

---

### 8. Elaborazione dei dati di posizione

I report di stato possono contenere `MPos`, `WPos` e `WCO` in qualsiasi combinazione. Il modulo deriva l'insieme mancante e inoltra tutti e tre a `ESP3DValues`.

```mermaid
flowchart TD
    STATUS([Report di stato]) --> PARSE[Analizza MPos / WPos / WCO\nfino a 6 assi ciascuno]
    PARSE --> LOAD[Carica il WCO memorizzato dai valori\nse il WCO è assente dal report]
    LOAD --> DERIVE{Posizioni mancanti?}
    DERIVE -->|WPos mancante| CALC_W[WPos = MPos meno WCO\nlimitato al numero minimo di assi]
    DERIVE -->|MPos mancante| CALC_M[MPos = WPos più WCO\nlimitato al numero minimo di assi]
    DERIVE -->|Entrambi presenti| SKIP[Nessuna derivazione necessaria]
    CALC_W & CALC_M & SKIP --> DISPATCH[Invio a ESP3DValues\nposition_mx/my/mz/ma/mb/mc\nposition_wx/wy/wz/wa/wb/wc\nwco_x/y/z/a/b/c]
    DISPATCH --> AXES[Aggiorna axis_count\nPianifica le richieste di homing]
```

Le posizioni e il WCO mantengono la precisione di report del firmware (a14): 3 decimali in mm, 4 in pollici (`report_unit` = `1`). `|Pn:` viene riportato solo mentre un pin è attivo; senza di esso `pin_states` viene azzerato una sola volta, quindi l'interfaccia web scarta i pin obsoleti.

---

### 9. Query di homing

Dopo il primo report di stato che rivela il numero di assi, il modulo pianifica una query sequenziale una tantum delle impostazioni di homing:

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: sendHomingQueries(N)\nArm error:3 finestra di ignoramento = N*2

    Handler->>grblHAL: $22
    grblHAL-->>Handler: $22=3 - _homing_enable_flags = 0x03

    loop per asse da 0 a N-1
        Handler->>grblHAL: $44+i
        grblHAL-->>Handler: $44+i=<bitmask>
    end

    Note over Handler: _computeHomingValues()\nPubblica homing_cycle_* / homing_single_* in ESP3DValues
```

`_computeHomingValues()` ricava le osservabili per asse:
- **`homing_cycle_X`** = `"1"` se il bit dell'asse compare in una delle bitmask `$44–$49` E il bit 0 di `$22` è impostato  
- **`homing_single_X`** = `"1"` se `homing_cycle_X` è vero E il bit 1 di `$22` è impostato

---

### 10. Elenco dei file SD (`$F`)

`$F` / `$F+` di grblHAL produce un **elenco piatto** terminato da un semplice `ok` (nessun marcatore di fine `[/sd/]` come in FluidNC). Il modulo attiva un flag al momento dell'invio e intercetta l'`ok` terminale per inviare una sentinella sintetica alla schermata dei file.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL
    participant FilesScreen

    Handler->>grblHAL: $F  (_sd_listing_active = true)
    grblHAL-->>Handler: [FILE:/dir/part.nc SIZE:12345]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: [FILE:/dir/tool.nc SIZE:8765]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: ok
    Note over Handler: _sd_listing_active = false
    Handler->>FilesScreen: firmware_file_entry = "[FILE_LIST_END]"
```

I prefissi dei punti di mount vengono rimossi in fase di inoltro: `/sd/dir/x` → `dir/x`, `/dir/x` → `dir/x`.

---

### 11. Cronologia dei messaggi

I messaggi di errore e di informazione di grblHAL vengono accumulati in un `std::deque<FirmwareMessage>` di dimensione limitata (max 30 voci). L'accesso è protetto da `_message_history_mutex` perché sia il task RX (writer) sia la schermata di stato del firmware LVGL (reader) vengono eseguiti in parallelo.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;    // ERR or INFO
    std::string content;
};
```

`getMessageHistory()` restituisce una **copia istantanea** presa sotto il mutex — la deque attiva non viene mai esposta a chiamanti che potrebbero conservarla tra un frame LVGL e l'altro.

**Memoria esaurita (a14):** la costruzione della stringa e l'inserimento nella deque sono racchiusi in `try` / `catch (std::bad_alloc)`; in caso di OOM nel task RX il messaggio viene scartato e la cronologia precedente viene mantenuta, invece di `abort()` che azzera la scheda.

### 12. Reset prima della ripresa e impostazioni di destinazione (a14)

- `requestResetBeforeResume()` (STOP di sondatura e cambio utensile) arma la macchina a stati condivisa con i target FluidNC e grbl: quando è armata, un cycle start `~` inviato tramite `sendGcode()` diventa `gcodeHostService.resetAll()` + soft reset `0x18`. Qualsiasi stato diverso da HOLD (o RUN subito dopo `!`), incluso TOOL, la azzera. Vedi [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14).
- `sendGcode()` imposta `msg->realtime` in base al tipo di comando che riconosce.
- Le voci di file `$F` e il marcatore `[FILE_LIST_END]` vengono pubblicati con `set_value_wait()`.
- Nuove impostazioni di destinazione (stesse chiavi e stessi valori predefiniti di FluidNC, vedi [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14)): `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, `esp3d_<axis>_probe_params`, liste di jog con sezioni `mm;…;in;…`, `esp3d_jog_wheel_sensitivity` (build dell'encoder).

---

## Riferimento delle classi

### `ESP3DGCodeHandlerService`

**File**: `main/target/cnc/grblhal/esp3d_gcode_handler_service.h`  
**Istanza globale**: `esp3dGcodeHandler`

#### Ciclo di vita

| Metodo | Descrizione |
|--------|-------------|
| `begin()` | Legge `esp3d_polling_interval` e `esp3d_mpg_enabled` da NVS; imposta `_started = true` |
| `handle()` | Chiamato a ogni tick del task host; guida `sendStartupCommands()`, `_tickMpgStateMachine()`, `tickHomingQueries()` |
| `end()` | Azzera tutti gli stati; cancella la cronologia dei messaggi; azzera lo stato di MPG e homing |

#### Comandi in uscita

| Metodo | Descrizione |
|--------|-------------|
| `sendGcode(data, origin, requestId, cmdType, priority)` | Pipeline di invio unificata con gating MPG, iniezione di newline e dispatch dei messaggi |
| `sendPingCommand()` | Invia `?` a priorità normale |
| `sendStartupCommands()` | Guida la macchina a stati di avvio multi-fase |
| `sendHomingQueries(axis_count)` | Arma la sequenza one-shot di query di homing |
| `updateReportingInterval(ms)` | Salva su NVS; invia `$481=N` e attiva/disattiva condizionalmente `0x8C` |
| `runMacroFile(path)` | Esegue una macro SD inviando `$F=<absolute_path>` |

#### Elaborazione dei dati in ingresso

| Metodo | Descrizione |
|--------|-------------|
| `getType(data)` | Classifica una riga ricevuta in `ESP3DDataType` |
| `processCommand(data)` | Gestisce le risposte tra parentesi quadre, gli errori, gli allarmi, le impostazioni e `ok` |
| `processStatus(data)` | Analizza i report di stato `<...>`; aggiorna tutte le osservabili di posizione e di stato |
| `hasAck(command)` | Restituisce `true` per i comandi non realtime (generano `ok`) |
| `hasMultiLineReport(data)` | Restituisce sempre `false` (grblHAL usa report su una singola riga) |
| `forwardToScreen(command)` | Instrada i messaggi `M117` verso l'osservabile `status_bar_label` |

#### Macchina a stati MPG

| Metodo | Descrizione |
|--------|-------------|
| `getMpgState()` | Restituisce il `MpgState` corrente |
| `isMpgEnabled()` | Restituisce l'impostazione NVS |
| `canSendNormalCommand()` | `true` se il MPG è disabilitato o lo stato è `ACTIVE` |
| `resetStartupCommandsSent()` | Thread-safe: incrementa il contatore di generazione per richiedere il reset di avvio da qualsiasi task |

#### Controllo del flusso di streaming (utilizzato da GCode Host)

| Metodo | Restituisce | Descrizione |
|--------|--------|-------------|
| `getStreamMaxInFlight()` | `4` | Numero massimo di righe simultanee in volo |
| `getStreamPlannerBlocksFree()` | `uint8_t` | Valore in tempo reale dal campo planner `\|Bf:` |
| `getStreamRxBytesFree()` | `uint16_t` | Valore in tempo reale dal campo byte RX `\|Bf:` |
| `getStreamRxBufferSize()` | `1024` | Dimensione dell'anello RX seriale di grblHAL (limite massimo) |

#### Cronologia dei messaggi

| Metodo | Descrizione |
|--------|-------------|
| `addMessageToHistory(type, content)` | Aggiunge alla deque con limite massimo; notifica l'observable `message_history` |
| `getMessageHistory()` | Restituisce una copia istantanea protetta dal mutex |
| `clearMessageHistory()` | Svuota la deque e notifica l'observable |
| `getMessageCount()` | Restituisce il conteggio corrente protetto dal mutex |

#### Utilità statiche

| Metodo | Descrizione |
|--------|-------------|
| `isRealTimeCommand(cmd)` | `true` per tutti i comandi realtime a singolo byte, inclusi `0x87`, `0x8B`, `0x8C` |
| `isSafetyCommand(cmd)` | `true` per `?`, `0x18`, `!`, `~`, `0x85` |
| `parseMCodes(gc_state)` | Restituisce la bitmask dei codici M attivi (M3/M4/M5/M7/M8/M9) |
| `extractWCS(parser_state)` | Estrae il sistema di coordinate di lavoro corrente (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Estrae un valore numerico con il prefisso di lettera indicato |

---

## Enumerazioni principali

### `MpgState`

```cpp
enum class MpgState : uint8_t {
    DISCONNECTED = 0,  // No transport — server_status "?"
    UNKNOWN      = 1,  // State not yet determined — server_status "T"
    PASSIVE      = 2,  // Token held by another sender — server_status "R"
    ACTIVE       = 3,  // Token held by this pendant — server_status "C"
};
```

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // Auto-detect: realtime if single byte, else normal
    normal   =  0,  // Requires newline and ok ACK; subject to MPG gate
    realtime =  1,  // Single byte; no newline, no ACK; always passes gate
};
```

### `MCodeMask`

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

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1
};
```

---

## Valori osservabili aggiornati

Le seguenti voci di `ESP3DValuesIndex` sono scritte da questo modulo e consumate dalle schermate dell'interfaccia grblHAL:

| Osservabile | Origine | Descrizione |
|-----------|--------|-------------|
| `server_status` | Macchina a stati MPG, welcome | Stato della connessione: `"?"` / `"T"` / `"R"` / `"C"` |
| `firmware_status` | `processStatus`, errori, allarmi | Stato del controller oppure `"ERROR:N"` / `"ALARM:N"` |
| `last_error_status` | errori, allarmi | Testo di errore/allarme leggibile |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | Posizioni della macchina (fino a 6 assi) |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | Posizioni di lavoro (fino a 6 assi) |
| `wco_x/y/z/a/b/c` | `processStatus` | Offset delle coordinate di lavoro |
| `axis_count` | `processStatus`, `[AXS:]` | Numero di assi rilevati |
| `axis_names` | `[AXS:N:names]` di `$I` (al massimo 6 lettere) | ad es. `"XYZABC"`, `"XYZU"`. `$376` è il bitfield degli assi rotativi, mantenuto nell'handler (`isRotaryAxis()`), non un osservabile |
| `feed_rate` | `processStatus` `\|FS:` / `\|F:` | Avanzamento corrente |
| `spindle_speed` | `processStatus` `\|FS:` / `\|S:` | Velocità del mandrino corrente |
| `feed_override` | `processStatus` `\|Ov:` | Override dell'avanzamento % |
| `rapid_override` | `processStatus` `\|Ov:` | Override del rapido % |
| `spindle_override` | `processStatus` `\|Ov:` | Override del mandrino % |
| `pin_states` | `processStatus` `\|Pn:` | Stringa degli ingressi attivi |
| `accessory_states` | `processStatus` `\|A:` | Stringa degli stati degli accessori |
| `homed_state` | `processStatus` `\|H:` | Stato di homing e bitmask degli assi |
| `tool_length_ref` | `processStatus` `\|TLR:` | Flag di riferimento della lunghezza utensile |
| `buffer_blocks` | `processStatus` `\|Bf:` | Blocchi del planner liberi |
| `buffer_bytes` | `processStatus` `\|Bf:` | Byte RX liberi |
| `planner_blocks` | `processCommand` `[OPT:]` | Dimensione totale del buffer del planner |
| `job_progress` | `processStatus` `\|SD:` | Avanzamento del job SD % |
| `job_filename` | `processStatus` `\|SD:` | Nome del file del job SD |
| `job_status` | `processStatus` | `"Processing"` / `"Complete"` / `"Idle"` |
| `job_current_line` | `processStatus` `\|Ln:` | Numero della riga in esecuzione |
| `fw_version` | `processCommand` `[VER:]` | Stringa della versione del firmware |
| `target_fw_info` | `processCommand` `[VER:]` | Uguale a `fw_version` |
| `board_name` | `processCommand` `[BOARD:]` | Stringa del nome della scheda |
| `fw_has_sd` | `processCommand` `[NEWOPT:]` | `"1"` se è presente una scheda SD |
| `fw_has_mpg` | `processCommand` `[NEWOPT:]` | `"1"` se la modalità MPG è disponibile |
| `parser_state` | `processCommand` `[GC:]` | Stringa completa dello stato del parser |
| `current_unit` | `processCommand` `[GC:]` | `"0"` = mm (G21), `"1"` = pollici (G20) |
| `probe_status` | `processCommand` `[PRB:]` | Dati del risultato della sonda |
| `firmware_file_entry` | `processCommand` `[FILE:]` / `ok` | Voce dell'elenco SD oppure `[FILE_LIST_END]` |
| `message_history` | `addMessageToHistory` | Contenuto del messaggio più recente |
| `homing_cycle_x/y/z/a/b/c` | `_computeHomingValues` | `"1"` se l'asse è omabile |
| `homing_single_x/y/z/a/b/c` | `_computeHomingValues` | `"1"` se l'homing a singolo asse è abilitato |
| `status_bar_label` | `forwardToScreen` (M117) | Testo della barra di stato della schermata |

---

## Configurazione (impostazioni NVS)

| Indice impostazione | Tipo | Descrizione |
|---------------|------|-------------|
| `esp3d_polling_interval` | `uint32_t` | Intervallo di auto-report in ms; `0` = lascia intatta la configurazione del controller |
| `esp3d_mpg_enabled` | `byte` | `0` = MPG disabilitato; valore diverso da zero = macchina a stati MPG attiva |

---

## Confronto con altri target CNC

| Funzionalità | cnc_grbl | cnc_fluidnc | **cnc_grblhal** |
|---------|----------|-------------|-----------------|
| Macchina a stati token MPG | No | No | Sì (4 stati, `0x8B`) |
| Auto-reporting (`$481`) | No | No | Sì (`$481` + `0x8C`) |
| Tempo reale esteso | No | No | Sì (`0x87`, `0x8B`, `0x8C`, `0xA3`) |
| Protocollo di elenco SD | scansione POSIX (lato pulsantiera) | `$F` con marcatore finale `[/sd/]` | `$F` elenco flat, finale `ok` semplice |
| Query della modalità degli assi (`$376`) | No | No | Sì (ABC vs UVW) |
| Informazioni sugli assi (`[AXS:]`) | No | No | Sì |
| Opzioni estese (`[NEWOPT:]`) | No | No | Sì |
| Codici di errore | 1–38 | 1–38 | 1–88, 253 |
| Codici di allarme | 1–9 | 1–9 | 1–21 |
| Query delle impostazioni di homing | No | No | Sì (`$22`, `$44`–`$49`) |
| Rilevamento del benvenuto | prefisso `"Grbl"` | prefisso `"Grbl"` | prefisso `"Grbl"` |
| Fasi di avvio | Semplice | Semplice | Sequenza a 10 fasi |

---

## Sicurezza dei thread

| Risorsa | Protezione | Accessibile da |
|----------|-----------|-------------|
| `_message_history` | `pthread_mutex_t _message_history_mutex` | task RX (writer), schermata LVGL (reader) |
| `_startup_reset_generation` | `std::atomic<uint32_t>` | qualsiasi task (writer), task host (reader) |
| Tutti gli altri stati | solo il task host (single-writer) | `handle()` viene chiamato da un solo task |

Il reset di avvio utilizza un **pattern di contatore di generazione**: i chiamanti incrementano il contatore atomico da qualsiasi task tramite `resetStartupCommandsSent()`; il task host confronta `_startup_reset_generation` con `_startup_reset_applied` all'inizio di `sendStartupCommands()` e applica il reset tra le fasi — la macchina a stati delle fasi non osserva mai uno stato di reset parziale.

---

## Vincoli di memoria

In base ai [vincoli di memoria di ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) del progetto:

- Tutti i buffer di invio usano array di dimensione fissa sullo stack (`kSendBufferSize = 256`)
- Nessun VLA e nessun `std::string` non limitato nei percorsi critici
- `_message_history` è limitato a `MAX_FIRMWARE_MESSAGE_HISTORY = 30` voci
- `getMessageHistory()` restituisce una copia istantanea — il deque live non viene mai esposto ai chiamanti che potrebbero conservarlo tra i frame LVGL

---

## Documentazione correlata

| Documento | Descrizione |
|----------|-------------|
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Architettura principale dell'host GCode — come vengono consumati `sendGcode()` e le metriche del flow control |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Macchina a stati dello streaming, flow control, scheduler |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del trasporto e macchina a stati di `server_status` |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Sistema di priorità dei messaggi usato da `sendGcode()` |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema di schermate dell'interfaccia — come le schermate grblHAL si sottoscrivono agli osservabili |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice funzionalità × SKU, incluso il target grblHAL |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilità delle funzionalità e vincoli di risorse |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Regole su heap, frammentazione e allocazione |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Macro di logging e flusso di debug |
