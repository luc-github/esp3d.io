---
title: "Estensione del supporto G-code"
---

# Estensione del supporto G-code
File sorgente rilevanti

- [docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md?plain=1)
- [docs/ux_flows/grblhal/jog_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md?plain=1)
- [docs/ux_flows/grblhal/macros_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md?plain=1)
- [docs/ux_flows/grblhal/probe_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md?plain=1)
- [docs/ux_flows/grblhal/status_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md?plain=1)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)
- [main/target/cnc/grblhal/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h)

Scopo: questo documento guida gli sviluppatori nell'estensione del servizio handler G-code per supportare nuovi comandi del firmware, analizzare informazioni di stato aggiuntive e integrare funzionalità personalizzate con il firmware FluidNC/grblHAL. Tratta la classificazione dei comandi, l'analisi dello stato, l'elaborazione delle risposte e l'integrazione con il sistema dei valori in tempo reale.

Per informazioni sull'architettura complessiva dell'handler G-code e sul sistema di sottoscrizione dei valori, consulta [Servizio handler G-code](UI_Framework_and_Screens.md) e [Sistema dei valori in tempo reale](ui_core.md). Per aggiungere nuovi valori in tempo reale al sistema, consulta [Aggiunta di valori in tempo reale](guide_adding_realtime_values.md).

---

## Sistema di classificazione dei comandi

L'handler G-code classifica i comandi in diverse categorie per determinare la gestione corretta, i requisiti di conferma e i protocolli di trasmissione.

### Enumerazione dei tipi di comando

Il sistema definisce i tipi di comando in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86):

```
enum class ESP3DCommandType : int8_t {
    unknown = -1,
    normal = 0,
    realtime = 1
};
```

### Array di classificazione

I comandi sono classificati tramite array statici nell'implementazione. Ad esempio, `screenCommands` identifica i comandi di visualizzazione dell'interfaccia come `M117`, che vengono inoltrati alla barra di stato.

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#157](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L157-L157)

---

## Invio di comandi G-code

### L'interfaccia sendGcode()

Il metodo principale per inviare G-code è `ESP3DGCodeHandlerService::sendGcode()` definito in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

```
bool sendGcode(const char* data, 
               ESP3DClientType origin = ESP3DClientType::system,
               ESP3DRequest requestId = {.id = 0},
               ESP3DCommandType cmdType = ESP3DCommandType::unknown,
               ESP3DMessagePriority priority = ESP3DMessagePriority::normal);
```

### Diagramma del flusso dei comandi

Questo diagramma mostra come `ESP3DGCodeHandlerService` interagisce con le entità `ESP3DCommands` ed `ESP3DClient` per inviare il G-code.

Title: "Flusso di invio del G-code"

```mermaid
flowchart TD
    A["sendGcode(data, origin, requestId, cmdType)"]
    B["cmdType?"]
    C["needsNewline = false"]
    D["needsNewline = (data#91;len-1#93; != '\n')"]
    E["isRealTimeCommand(data)"]
    F["esp3dCommands.canSendData()"]
    G["return false"]
    H["ESP3DClient::newMsg()"]
    I["needsNewline?"]
    J["tempBuffer = data + '\n'"]
    K["usa i dati così come sono"]
    L["setDataContent()"]
    M["imposta request_id, type"]
    N["esp3dCommands.dispatch()"]
    O["return result"]
    A --> B
    B --> C
    B --> D
    B --> E
    E --> C
    E --> D
    C --> F
    D --> F
    F --> G
    F --> H
    H --> I
    I --> J
    I --> K
    J --> L
    K --> L
    L --> M
    M --> N
    N --> O
```

### Gestione dei comandi in tempo reale e dei comandi normali

Il sistema supporta i comandi GRBL in tempo reale standard definiti come macro in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-79](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L79):

- Comandi principali: `GRBL_RT_STATUS_REPORT` (`?`), `GRBL_RT_FEED_HOLD` (`!`), `GRBL_RT_SOFT_RESET` (`0x18`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#46-49](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L46-L49)
- Override: Feed (`0x90`-`0x94`), Rapid (`0x95`-`0x97`) e Spindle (`0x99`-`0x9E`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#57-74](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L57-L74)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

---

## Estensione dell'analisi dello stato

### Formato dei messaggi di stato

I report di stato di FluidNC e grblHAL seguono il pattern `<State|Field1:Value1|Field2:Value2|...>`. Il parser estrae i campi e li invia al sistema dei valori.

### Architettura dell'elaborazione dello stato

Title: "Architettura dell'analisi dello stato del firmware"

```mermaid
flowchart TD
    A["processStatus(data)"]
    B["isStatus(data)"]
    C["return false"]
    D["Estrai lo stato del firmware (tra '<' e '|')"]
    E["esp3dTftValues.set_value (firmware_status)"]
    F["Analizza MPos, WPos, WCO"]
    G["WCO presente?"]
    H["Carica il WCO memorizzato da esp3dTftValues"]
    I["Memorizza i valori WCO"]
    J["Calcola le posizioni mancanti WPos = MPos - WCO"]
    K["Invia le posizioni a position_wx/wy/wz/wa/wb/wc"]
    L["Estrai la velocità di avanzamento (FS o F)"]
    M["Estrai la velocità del mandrino (FS o S)"]
    N["Estrai gli override (Ov)"]
    O["Estrai stati dei pin (Pn)"]
    P["Estrai informazioni del buffer (Bf)"]
    Q["Estrai avanzamento del lavoro (SD)"]
    R["return true"]
    A --> B
    B --> C
    B --> D
    D --> E
    E --> F
    F --> G
    G --> H
    G --> I
    H --> J
    I --> J
    J --> K
    K --> L
    L --> M
    M --> N
    N --> O
    O --> P
    P --> Q
    Q --> R
```

### Estensioni specifiche di grblHAL

Per grblHAL, l'handler implementa una macchina a stati MPG per gestire i token di controllo [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109):

- `DISCONNECTED`: nessuna connessione di trasporto.
- `UNKNOWN`: trasporto connesso, stato MPG non ancora determinato.
- `PASSIVE`: connesso, solo lettura (token detenuto da un altro mittente).
- `ACTIVE`: connesso, controllo completo (token detenuto da questa pulsantiera).

Utilizza comandi realtime specifici come `GRBLHAL_RT_MPG_MODE_TOGGLE` (`0x8B`) per acquisire il token [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L86-L86)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)[main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)

---

## Elaborazione di nuovi tipi di risposta

### Flusso di elaborazione dei comandi

Il dispatcher principale `processCommand()` instrada le risposte in ingresso del firmware in base ai prefissi [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149):

Title: "Flusso dello smistamento delle risposte"

```mermaid
flowchart LR
    A["processCommand(data)"]
    B["Tipo di risposta?"]
    C["return true (riconosciuto)"]
    D["isStatus(data)"]
    E["processStatus(data)"]
    F["Identificazione del firmware"]
    G["imposta connection_status = 'C'"]
    H["Analizza il codice di errore"]
    I["Cerca il testo tramite fluidnc_error_text(N)"]
    J["Analizza il codice di allarme"]
    K["Cerca il testo tramite fluidnc_alarm_text(N)"]
    Q["Stato del parser"]
    R["Estrai i comandi modali"]
    S["imposta il valore di parser_state"]
    T["Messaggio di errore"]
    U["addMessageToHistory(ERR)"]
    W["Messaggio informativo"]
    X["addMessageToHistory(INFO)"]
    A --> B
    B --> C
    B --> D
    D --> E
    B --> F
    F --> G
    B --> H
    H --> I
    B --> J
    J --> K
    B --> Q
    Q --> R
    R --> S
    B --> T
    T --> U
    B --> W
    W --> X
```

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)

---

## Sistema di cronologia dei messaggi

### Architettura

Il sistema di cronologia dei messaggi fornisce un buffer circolare per i messaggi del firmware (`MSG:ERR` e `MSG:INFO`) in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114):

Title: "Struttura della cronologia dei messaggi"

```mermaid
classDiagram
    class FirmwareMessageType {
        <<enumeration>>
        INFO = 0
        ERR = 1
    }
    class FirmwareMessage {
        +FirmwareMessageType type
        +string content
    }
    class ESP3DGCodeHandlerService {
        -deque<FirmwareMessage> _message_history
        -MAX_FIRMWARE_MESSAGE_HISTORY = 30
        +addMessageToHistory(type, content)
        +getMessageHistory() : deque<FirmwareMessage>
    }
    ESP3DGCodeHandlerService --> FirmwareMessage
    FirmwareMessage --> FirmwareMessageType
```

### Utilizzo della cronologia dei messaggi

Il `FirmwareStatusScreen` si sottoscrive agli aggiornamenti della cronologia dei messaggi per aggiornare l'elenco dei messaggi dell'interfaccia [main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) Usa `refreshMessageList()` per recuperare i dati dal buffer della cronologia di `esp3dGcodeHandler` [main/display/cnc/screens/firmware_status_screen.cpp#80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L80-L80)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114)[main/display/cnc/screens/firmware_status_screen.cpp#77-80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L80)

---

## Esempi pratici

### Esempio: macchina a stati per il cambio utensile

La schermata di cambio utensile dimostra un'integrazione complessa del G-code con il tracciamento degli stati:

1. IDLE: in attesa dell'input dell'utente.
2. MOVING_TO_CHANGE: comando `M6T<num>` inviato.
3. WAITING_USER: firmware in stato `HOLD`.
4. PROBING: l'utente ha ripreso; la macchina esegue la sonda ETS.
5. SUCCESS/FAILED: stati terminali dell'operazione.

### Esempio: estrazione dei valori di stato del parser

Le funzioni di utilità nell'handler permettono di estrarre valori modali specifici dalla risposta di stato del parser `$G`. Ad esempio, `parseMCodes` estrae gli stati del mandrino/refrigerante [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

---

## Checklist riepilogativa

Quando si estende il supporto per il G-code:

- Classifica del tipo di comando: determina se il comando è `realtime` (immediato, senza newline) o `normal`[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)
- Estensione dell'analisi dello stato: aggiorna `processStatus` per gestire i nuovi campi nel report di stato `<...>` [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)
- Invio ai Values: usa `esp3dTftValues.set_value()` per propagare i dati analizzati all'interfaccia.
- Gestione dell'avvio: aggiungi i comandi di inizializzazione a `sendStartupCommands()` se la nuova funzione richiede la configurazione della macchina [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L163-L163)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L163)
