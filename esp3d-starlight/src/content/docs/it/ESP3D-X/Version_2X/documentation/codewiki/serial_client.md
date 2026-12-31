---
title: "Modulo Serial Client"
---

# Modulo Serial Client

## Introduzione

Il modulo **Serial Client** (`main/modules/serial/`) implementa il trasporto seriale hardware basato su UART per la comunicazione con la macchina CNC. È il collegamento CNC principale nella configurazione predefinita della pulsantiera (CNC seriale/USB + telecomando WiFi), in cui la pulsantiera comunica con il controller CNC (FluidNC, grbl, grblHAL) tramite una connessione UART diretta.

Il modulo fornisce un canale UART full-duplex e orientato alle righe, una coda di messaggi bidirezionale (che utilizza l'infrastruttura condivisa `ESP3DClient`), un handshake di connessione automatico, un meccanismo periodico di ping/timeout di inattività e i controlli in tempo di esecuzione per la modifica del baud rate e lo scambio dei pin RX/TX.

> **Nota sul modello di build:** Solo un trasporto CNC è attivo alla volta. Quando `SOCKET_CLIENT_SERVICE` è OFF (il valore predefinito), la seriale è il collegamento CNC. Vedi [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per il modello completo di selezione del trasporto e la [matrice delle risorse per funzionalità](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per i vincoli di memoria.

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph "Modulo client seriale"
        CFG["esp3d_serial_config_t<br/><small>esp3d_serial_config.h</small>"]
        CLIENT["ESP3DSerialClient<br/><small>esp3d_serial_client.h/.cpp</small>"]
        RXTASK["esp3d_serial_rx_task<br/><small>compito FreeRTOS</small>"]
    end

    subgraph "Piattaforma principale"
        BASE["ESP3DClient (base)<br/><small>esp3d_client.h</small>"]
        CMD["ESP3DCommands<br/><small>esp3d_commands.h</small>"]
        SETTINGS["ESP3DSettings / NVS<br/><small>esp3d_settings.h</small>"]
        VALUES["ESP3DValues<br/><small>esp3d_values.h</small>"]
    end

    subgraph "Integrazione CNC"
        GCODEHANDLER["ESP3DGCodeHandlerService<br/><small>esp3d_gcode_handler_service.h</small>"]
        GCODEHOST["ESP3DGCodeHostService<br/><small>esp3d_gcode_host_service.h</small>"]
    end

    subgraph "ESP-IDF UART Driver"
        UART["uart_driver / GPIO"]
    end

    subgraph "Interfaccia / Display"
        UI["ESP3DValues:<br/>connection_status<br/>server_status"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> RXTASK
    RXTASK --> CLIENT
    CLIENT --> CMD
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODEHANDLER
    GCODEHANDLER --> GCODEHOST
    CLIENT --> UART
    UART --> CLIENT
    VALUES --> UI

    style CLIENT fill:#4a90d9,color:#fff
    style RXTASK fill:#5ba85b,color:#fff
    style CFG fill:#d97a4a,color:#fff
```

---

## Riferimento ai file

| File | Ruolo |
|---|---|
| `main/modules/serial/esp3d_serial_config.h` | Struct di configurazione `esp3d_serial_config_t` |
| `main/modules/serial/esp3d_serial_client.h` | Dichiarazione della classe `ESP3DSerialClient` |
| `main/modules/serial/esp3d_serial_client.cpp` | Implementazione + task FreeRTOS |

---

## Componenti principali

### `esp3d_serial_config_t`

Definita in `esp3d_serial_config.h`. Raggruppa tutti i parametri del driver UART in un'unica struct, così il client può essere (ri-)configurato senza disperdere costanti nel codice.

```c
typedef struct {
    uart_port_t   port;             // UART_NUM_0 / UART_NUM_1 / UART_NUM_2
    gpio_num_t    rx_pin;           // Physical RX GPIO
    gpio_num_t    tx_pin;           // Physical TX GPIO
    gpio_num_t    rts_pin;          // RTS GPIO (GPIO_NUM_NC if unused)
    gpio_num_t    cts_pin;          // CTS GPIO (GPIO_NUM_NC if unused)
    bool          swap_rx_tx;       // Runtime pin-swap flag
    uart_config_t uart_config;      // ESP-IDF standard UART config (baud, bits, parity…)
    size_t        rx_buffer_size;   // Driver RX ring-buffer (bytes)
    size_t        tx_buffer_size;   // Driver TX ring-buffer (bytes)
    uint16_t      rx_flush_timeout; // ms — flush partial line if no new byte arrives
    uint32_t      task_priority;    // FreeRTOS priority for the RX task
    uint32_t      task_stack_size;  // RX task stack in bytes
    BaseType_t    task_core;        // Core affinity (0 or 1)
} esp3d_serial_config_t;
```

La singola istanza globale `esp3dSerialConfig` viene popolata in fase di compilazione a partire dalle macro specifiche della scheda (`UART_PORT_IDX`, `UART_RX_PIN`, `UART_TX_PIN`, ecc.) definite tramite `serial_def.h` → `board_config.h`. `loadSettings()` quindi sovrascrive `baud_rate` e `swap_rx_tx` a runtime dai valori NVS.

---

### `ESP3DSerialClient`

Dichiarata in `esp3d_serial_client.h`, eredita da `ESP3DClient` (vedi [`esp3d_core.md`](esp3d_core.md)).

#### Diagramma delle classi

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +enqueueTxByPriority(msg) bool
        +setRxMaxSize(max)
        +setTxMaxSize(max)
        #purgeRxByOrigin()
        #purgeTxByOrigin()
    }

    class ESP3DSerialClient {
        +configure(config) bool
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +readSerial()
        +pushMsgToRxQueue(msg, size) bool
        +isEndChar(ch) bool
        +started() bool
        +canSendData() bool
        +isActive() bool
        +reconnect()
        +disconnect()
        +change_baud_rate(baud) esp_err_t
        +swap_rx_tx(swap) esp_err_t
        +resetInitCommand()
        +isInitCommandSent() bool
        +markInitCommandSent()
        +resetTaskHandle()
        #loadSettings()
        -sendInitCommand()
        -sendPingCommand()
        -_configure_uart_pins()
        -_config esp3d_serial_config_t*
        -_xHandle TaskHandle_t
        -_started bool
        -_active bool
        -_data uint8_t*
        -_buffer uint8_t*
        -_bufferPos size_t
        -_init_command_sent bool
        -_ping_command_sent bool
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
    }

    ESP3DClient <|-- ESP3DSerialClient
```

#### Ruoli dei membri principali

| Membro | Tipo | Scopo |
|---|---|---|
| `_started` | `bool` | Driver UART installato e task RX in esecuzione |
| `_active` | `bool` | Elaborazione abilitata. `false` dopo `disconnect()`, `true` dopo `reconnect()` |
| `_init_command_sent` | `bool` | Handshake di init inviato alla CNC; reimpostato in caso di timeout/riconnessione/disconnessione |
| `_ping_command_sent` | `bool` | Ping inviato (informativo; protegge il tracciamento dei ping) |
| `_data` | `uint8_t*` | Buffer di lettura grezza — output diretto di `uart_read_bytes()` |
| `_buffer` | `uint8_t*` | Buffer di assemblaggio della riga — accumula i byte fino a `\n`/`\r` o fino al riempimento del buffer |
| `_bufferPos` | `size_t` | Posizione di scrittura corrente in `_buffer` |
| `_config` | ptr | Puntatore alla struct di configurazione attiva (punta a `esp3dSerialConfig`) |
| `_xHandle` | `TaskHandle_t` | Handle di `esp3d_serial_rx_task`; azzerato dal task prima dell'auto-eliminazione |

---

## Gestione del ciclo di vita

```mermaid
sequenceDiagram
    participant System as ESP3DX::begin()
    participant Client as ESP3DSerialClient
    participant UART as ESP-IDF UART Driver
    participant Task as esp3d_serial_rx_task
    participant CNC as Controllore CNC

    System->>Client: begin()
    Note over Client: Rilascia la memoria BT se BT non è in uso
    Client->>Client: loadSettings() → NVS baud/swap
    Client->>Client: malloc(_data, _buffer)
    Client->>Client: pthread_mutex_init(rx, tx)
    Client->>UART: uart_driver_install()
    Client->>UART: uart_param_config()
    Client->>Client: _configure_uart_pins()
    Client->>Client: _started=true, _active=true
    Client->>Task: esp3d_task_create_pinned()

    loop while started()
        Task->>Client: readSerial()
        alt isActive()
            Client->>UART: uart_read_bytes()
            UART-->>Client: byte grezzi
            Client->>Client: Assembla le righe → pushMsgToRxQueue()
        else
            Client->>Client: wait(ESP3D_MINIMAL_WAIT)
        end
    end

    System->>Client: end()
    Client->>Client: _started=false
    Client->>Client: clearRxQueue(), clearTxQueue()
    Note over Client: Attendere fino a 500 ms l'uscita del task
    Client->>UART: uart_driver_delete()
    Client->>Client: free(_data, _buffer), distruzione dei mutex
```

### `begin()`

1. **Rilascio della memoria BT** — se non è selezionata né `ESP3D_BT_SERIAL_FEATURE` né `ESP3D_BT_BLE_FEATURE`, rilascia la memoria del controller BT (recupera ~70 KB di DRAM).
2. **Dimensionamento delle code** — RX max 4 KB (2 KB per gli output non CNC), TX max 4 KB (per bufferizzare in un solo passaggio un output di aiuto completo di `[ESP0]` a 115 200 baud).
3. **`loadSettings()`** — legge `esp3d_baud_rate` e `esp3d_swap_rx_tx` da NVS; in caso di valori non validi torna ai valori predefiniti.
4. **Allocazione dei buffer** — due blocchi `malloc()` di `rx_buffer_size` byte ciascuno; interrompe in caso di errore, registrando l'heap libero e il blocco libero più grande.
5. **Inizializzazione dei mutex** — un `pthread_mutex_t` separato per la coda RX e uno per la coda TX.
6. **Installazione del driver UART** — `uart_driver_install()` con ring buffer raddoppiato per avere margine.
7. **Configurazione dei pin** — `_configure_uart_pins()` gestisce lo swap opzionale.
8. **Creazione del task** — `esp3d_task_create_pinned()` sul core configurato.
9. **Stato iniziale** — imposta `connection_status = "T"` (connessione in corso) tramite `ESP3DValues` se la seriale è il client di output.

### `end()`

Si chiude ordinatamente in ordine inverso: segnala al task di terminare azzerando `_started`, attende fino a 500 ms che il task si auto-elimini (il task chiama `resetTaskHandle()` prima di `vTaskDelete(NULL)`), lo elimina forzatamente se si blocca, distrugge i mutex (azzerando il puntatore della classe base per evitare UB da mutex obsoleti in caso di nuova chiamata), disinstalla il driver UART, quindi libera i buffer.

### `disconnect()` / `reconnect()`

| Azione | `disconnect()` | `reconnect()` |
|---|---|---|
| `_active` | `false` | `true` |
| `_init_command_sent` | `true` (disabilita il riavvio dell'inizializzazione) | `false` (consente il riavvio dell'inizializzazione) |
| Ring buffer RX UART | svuotato | svuotato |
| Coda RX del client | svuotata | svuotata |
| Coda TX del client | **svuotata** | non svuotata |
| `connection_status` | `"?"` | `"T"` (connessione in corso) |
| Ping immediato | — | sì (tramite `sendPingCommand()`) |

`disconnect()` svuota la coda TX per evitare che traffico stream/script obsoleto vada in timeout su una destinazione non presidiata. `reconnect()` viene chiamato dal pulsante di riprova dell'interfaccia: svuota i dati RX obsoleti e invia subito un ping, così la CNC risponde senza attendere fino a 10 s il timer del ping periodico.

---

## Macchina a stati della connessione

```mermaid
stateDiagram-v2
    [*] --> Stopped

    Stopped --> Connecting : begin()
    note right of Connecting : connection_status = 'T'

    Connecting --> Connected : dati validi ricevuti\nsendInitCommand() viene eseguita\nil gestore GCode conferma l'identità
    note right of Connected : connection_status = 'C'

    Connected --> Connecting : timeout di inattività 30 s\nreset di _init_command_sent
    Connected --> Disconnected : disconnect() chiamata
    note right of Disconnected : connection_status = '?'

    Connecting --> Disconnected : timeout di 30 s senza init inviata\nbloccato su T, costretto al punto interrogativo

    Disconnected --> Connecting : reconnect() chiamata
    note right of Connecting : connection_status = 'T'\nping immediato inviato

    Connected --> Stopped : end()
    Connecting --> Stopped : end()
    Disconnected --> Stopped : end()
```

**Codici di stato** usati in `ESP3DValuesIndex::connection_status`:

| Codice | Significato |
|---|---|
| `"T"` | Connessione in corso / tentativo |
| `"C"` | Connesso e identificato |
| `"?"` | Disconnesso / sconosciuto |
| `"U"` | Non inizializzato (prima di `begin()`) |

---

## Flusso dei dati

### Percorso RX (CNC → Pulsantiera)

```mermaid
flowchart TD
    UART_HW["UART hardware RX"] -->|ISR riempie il ring buffer| DRIVER["driver UART ESP-IDF"]
    DRIVER -->|uart_read_bytes timeout 10 ms| RXTASK["esp3d_serial_rx_task"]
    RXTASK --> READSERIAL["readSerial()"]

    READSERIAL -->|Ciclo sui byte| ASSEMBLE["Assemblaggio della riga in _buffer\naccumula fino a newline o buffer pieno"]
    ASSEMBLE -->|Riga completa| FILTER{"Filtro del rumore BT\nsolo ESP3D_DISPLAY_FEATURE"}
    FILTER -->|Inizia con DISCONNECT| VALUPDATE["connection_status = punto interrogativo\nazzera i flag di init"]
    FILTER -->|Inizia con SCANNING| DROP["Scartato silenziosamente"]
    FILTER -->|riga valida| PUSH["pushMsgToRxQueue()"]
    PUSH -->|ESP3DMessage| RXQUEUE["Coda RX\ndeque di ESP3DClient\nmax 4 KB"]
    RXQUEUE -->|gestito nel task LVGL| CMD["esp3dCommands.process(msg)"]
    CMD --> GCODEHANDLER["ESP3DGCodeHandlerService\nanalizza le risposte\naggiorna i valori del display"]
    CMD --> RENDER["ESP3DRenderingClient\nse target = all_clients"]
```

### Percorso TX (pulsantiera → CNC)

```mermaid
flowchart TD
    GCODEHOST["GCode Host / comando UI"] -->|elaborazione msg| TXENQUEUE["enqueueTxByPriority\nalta priorità in testa alla coda"]
    TXENQUEUE --> TXQUEUE["Coda TX\nESP3DClient deque\nmax 4 KB"]
    TXQUEUE -->|gestione nel task LVGL| GATE{"canSendData\n_started E _active"}
    GATE -->|false dopo la disconnessione| HOLD["TX in sospeso\nin attesa di riconnessione"]
    GATE -->|true| WRITE["uart_write_bytes()"]
    WRITE --> UART_HW["UART Hardware TX"]
```

**Punti chiave del design:**
- Il task RX chiama `readSerial()` che blocca fino a 10 ms all'interno di `uart_read_bytes()`. Non viene aggiunto alcun `vTaskDelay` extra, per minimizzare la latenza dell'ACK durante lo streaming di GCode.
- Lo svuotamento TX viene eseguito in `handle()` sul task LVGL (Core 1), controllato da `canSendData()`. Questo impedisce che TX venga svuotato mentre `_active == false`.
- Lo svuotamento RX in `handle()` **non** è volutamente controllato da `_active`, così le risposte in ingresso del firmware vengono comunque elaborate durante un evento di disconnessione.
- Quando la coda RX è piena, `pushMsgToRxQueue()` elimina i messaggi vecchi elaborandoli immediatamente (`esp3dCommands.process()`) per fare spazio, invece di scartare silenziosamente il messaggio in ingresso.

---

## Ping e timeout di inattività

Questo meccanismo viene compilato solo quando `ESP3D_DISPLAY_FEATURE` è abilitato e viene eseguito solo quando la seriale (o `uart_ext`) è il client di output attivo.

```mermaid
sequenceDiagram
    participant Task as ciclo readSerial()
    participant GCode as esp3dGcodeHandler
    participant Values as ESP3DValues

    Note over Task: lastActivity inizializzato a millis() alla prima chiamata
    Note over Task: lastPing inizializzato a millis() alla prima chiamata

    loop a ogni invocazione di readSerial()
        Task->>Task: age = now - lastActivity
        Task->>Task: pingAge = now - lastPing

        alt age > 10 000 ms E pingAge > 10 000 ms
            Task->>GCode: sendPingCommand()
            Task->>Task: lastPing = now
        end

        alt timeout di inattività age > 30 000 ms
            alt _init_command_sent == true era connesso
                Task->>Values: connection_status = "?"
                Task->>Values: server_status = "?"
                Task->>Task: _init_command_sent = false
            else L'inizializzazione non è mai stata inviata, bloccata su T
                Task->>Values: connection_status = "?"
            end
            Task->>Task: lastActivity = ora, riarmo per il ciclo successivo
        end
    end

    Note over Task: Dati validi ricevuti: lastActivity aggiornato
    Note over Task: Rumore BT DISCONNECT: azzera i flag di inizializzazione e lo stato
```

**Costanti:**

| Costante | Valore | Scopo |
|---|---|---|
| `ESP3D_PING_INTERVAL` | 10 000 ms | Periodo tra i ping automatici quando inattivo |
| `ESP3D_INACTIVITY_TIMEOUT` | 30 000 ms | Dichiara la disconnessione dopo questo numero di ms senza dati validi. Tramite `gcodeHostService.linkSilenceTimeoutMs()`: ciclo di homing di grblHAL (`firmware_status` `HOME`) → impostazione del timeout di homing se più lunga (grblHAL resta silenzioso durante l'homing) |

Le righe `SCANNING` del modulo BT non aggiornano `lastActivity`, quindi il ciclo ping/timeout funziona correttamente anche quando è collegato un modulo bridge Bluetooth e produce output periodico.

---

## Handshake di inizializzazione

```mermaid
sequenceDiagram
    participant Client as ESP3DSerialClient
    participant Handler as ESP3DGCodeHandlerService
    participant CNC as Controller CNC

    Note over Client: Primi dati validi ricevuti dalla CNC

    Client->>Client: sendInitCommand()
    alt _init_command_sent == false
        Client->>Handler: getInitCommand()
        Handler-->>Client: ad es. dollar-I e newline per FluidNC o vuoto per nessun target
        alt il comando non è vuoto
            Client->>Client: costruzione ESP3DMessage\norigin=serial type=unique
            Client->>Client: addTxData(msg)
            Client->>Client: _init_command_sent = true
            Client->>Handler: resetStartupCommandsSent()
            Client->>CNC: comando tramite UART TX
            CNC-->>Client: risposta di identità
            Note over Client: il GCode handler analizza la risposta\nimposta connection_status = 'C'
        else il comando è vuoto
            Client->>Client: _init_command_sent = true
            Note over Client: Handshake ignorato per le build con TARGET_IS_NONE
        end
    else già inviato
        Client->>Client: no-op
    end
```

---

## Configurazione runtime

### Cambio del baud rate (`change_baud_rate`)

```mermaid
sequenceDiagram
    participant UI as Schermata impostazioni
    participant Client as ESP3DSerialClient
    participant UART as Driver UART

    UI->>Client: change_baud_rate(new_baud)
    Client->>Client: azzera _init_command_sent e _ping_command_sent
    Client->>Client: pthread_mutex_lock rx_mutex e tx_mutex
    Client->>Client: flush()
    Client->>UART: uart_set_baudrate(port, new_baud)
    Client->>Client: _config.uart_config.baud_rate = new_baud
    Client->>Client: pthread_mutex_unlock tx_mutex e rx_mutex
    Client->>UART: uart_get_baudrate() verifica la velocità effettiva
```

Il reset di `_init_command_sent` assicura che l'handshake venga ripetuto al nuovo baud rate quando la CNC risponde.

### Scambio dei pin RX/TX (`swap_rx_tx`)

Alcune configurazioni di cavo hanno RX e TX fisicamente incrociati. `swap_rx_tx(bool)` riassegna i segnali GPIO tramite `esp_rom_gpio_connect_out/in_signal()` senza reinstallare il driver UART. L'impostazione viene salvata in NVS dalla schermata delle impostazioni.

```mermaid
flowchart LR
    A["swap_rx_tx == false"] -->|normale| B["Segnale TX su tx_pin\nSegnale RX su rx_pin"]
    C["swap_rx_tx == true"] -->|invertiti| D["Segnale TX su rx_pin\nSegnale RX su tx_pin"]
    B --> E["gpio_reset_pin su entrambi i pin fisici\nesp_rom_gpio_connect collega i segnali\ngpio_set_pull_mode PULLUP sul RX logico\n_bufferPos azzerato a 0"]
    D --> E
```

`_configure_uart_pins()` viene chiamata sia da `begin()` sia da `swap_rx_tx()`, così la configurazione dei pin è sempre coerente.

---

## Layout della memoria

```mermaid
graph LR
    subgraph "Heap DRAM"
        D1["_data\nrx_buffer_size byte\noutput grezzo di uart_read_bytes"]
        D2["_buffer\nrx_buffer_size byte\narea di lavoro per l'assemblaggio delle righe"]
        MRX["_rx_mutex\npthread_mutex_t"]
        MTX["_tx_mutex\npthread_mutex_t"]
        RXQ["RX Queue deque\nmax 4 KB di payload totale"]
        TXQ["TX Queue deque\nmax 4 KB di payload totale"]
    end

    subgraph "Buffer del driver UART"
        URX["UART RX ring buffer\nrx_buffer_size x 2"]
        UTX["UART TX ring buffer\ntx_buffer_size"]
    end
```

**Regole di allocazione (secondo i vincoli di memoria dell'ESP32):**
- Sia `_data` che `_buffer` sono allocati con `malloc()` in `begin()`. Se una delle due fallisce, `begin()` registra l'heap totale libero e il blocco libero più grande, quindi restituisce `false`.
- I buffer vengono liberati con `free()` in `end()` prima che la funzione restituisca.
- `rx_buffer_size` deriva da `UART_RX_BUFFER_SIZE * 2` (configurazione della scheda); il ring buffer del driver UART viene raddoppiato di nuovo (`rx_buffer_size * 2`) per lasciare margine al driver.
- Il massimo della coda TX è 4 KB, così che l'output completo dell'help di `[ESP0]` (~2700 byte) entri in un solo passaggio. A 115 200 baud la UART scarica ~115 byte per tick di 10 ms; un limite di 1 KB provoca un livelock in cui ogni ciclo di scarico libera meno di quanto la voce successiva aggiunge.
- Vedi [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per heap, frammentazione e compromessi RAM WiFi-vs-BT che influenzano le decisioni di dimensionamento.

---

## Modifiche a14

- **Risposte proprie inviate subito.** I messaggi ricevuti passano da `processRxMsg()` e `process()` chiama prima `sendOwnAnswer()`: una risposta lunga a un comando ricevuto su questo link (`[ESP400]`, `[ESP0]`, `[ESP740]`…) viene scritta subito invece di far traboccare la coda TX. La scrittura sul transport è stata estratta in `writeTxMsg()`, condivisa con lo scarico TX di `handle()`.
- **Ammissione con memoria scarsa e righe perse.** Ogni riga ricevuta passa prima da `rxAdmit()` (una riga rifiutata viene scartata volutamente); i fallimenti di allocazione chiamano `esp3d_rx_line_lost()`, e una riga non inviata alla CNC chiama `esp3d_tx_line_lost()` (il suo `ok` non arriverà mai, S21). Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Due ruoli.** `isCncLink()` è vero quando la seriale / UART Ext è l'output della CNC: risposte del controller, nessuna autenticazione. Altrimenti UART0 è una **console di comando**: con l'autenticazione (e se l'autenticazione seriale non è disabilitata) il suo livello è mantenuto dal client e controllato su **ogni** riga tramite `checkCommandChannelLine()`; un ospite può inviare solo comandi ESP, riceve risposte solo ai propri comandi (nessun flusso della macchina) e un testo di rifiuto negli altri casi; `logout()` gestisce `[ESP500]LOGOUT`. Una console avviata o riavviata parte come ospite. Vedi [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md), sezione 2.2.
- **Rilevamento dell'overflow UART (overflow di input S7).** Senza controllo di flusso il driver perde byte all'interno delle righe quando il suo ring RX è pieno, e questi potrebbero arrivare alla CNC come G-code troncato ma valido. Una coda di eventi UART (`UART_EVENT_QUEUE_SIZE` = 20) è installata solo per vedere `UART_FIFO_OVF` / `UART_BUFFER_FULL`; `readSerial()` la scarica senza bloccare a ogni ciclo, e `checkUartOverflow()` intercetta anche un ring trovato pieno quando gli eventi sono stati persi. Reazione: i dati in buffer vengono eliminati, la riga corrente e il resto della riga interrotta fino al prossimo carattere di fine vengono scartati e la perdita viene segnalata come overflow locale del buffer di questa sorgente (sul link CNC il flusso viene azzerato e i flussi si fermano con un errore). Gli eventi di overflow durante una pausa riguardano dati eliminati e non costituiscono una perdita.
- **Scritture complete.** `uart_write_bytes()` può restituire un conteggio parziale quando il ring TX è pieno; il resto veniva scartato, troncando il G-code a metà parola (`S1000` → `S1`). Ora il client resta in ciclo finché l'intero messaggio non è scritto, dormendo un tick reale quando non c'è progresso e rinunciando dopo circa 500 ms di un buffer TX bloccato.
- **Ping di avvio.** Appena il task host gcode viene eseguito, viene inviato un ping (come `reconnect()`), così un controller già in esecuzione risponde subito e la sequenza di avvio, che attende `server_status` `C`, non aspetta il primo ping dei 10 s. Il comando di inizializzazione (`$I`) viene scritto direttamente nella coda TX, non attraverso l'host gcode, perché viene inviato quando i comandi dell'host possono essere bloccati in attesa di un `ok`; il suo `ok` è inatteso per l'host, che non permette mai a un ack di questo tipo di terminare un comando non ancora inviato.
- **`begin()` robusto.** Nessun `ESP_ERROR_CHECK` (un fallimento non deve chiamare `abort()`); qualsiasi fallimento dopo l'installazione del driver esegue il rollback tramite `end()`, così una `begin()` successiva parte in modo pulito.
- **Segnalazione degli scarti a frequenza limitata.** I messaggi RX scartati da `pushMsgToRxQueue()` vengono segnalati una volta al secondo con un conteggio (un log di errore per riga, sotto un'inondazione, teneva occupato il task del core 0 finché non è scattato il watchdog del task, 2026-10-20).
- Il tipo di client segnalato è `uart_ext` quando è il client di output, `serial` negli altri casi.

---

## Flag di funzionalità di build

| Flag | Effetto su questo modulo |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Abilita il filtraggio del rumore BT, il ciclo ping/timeout e gli aggiornamenti di `connection_status` / `server_status` tramite `ESP3DValues` |
| `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` | Se entrambi sono assenti, `begin()` chiama `esp_bt_controller_mem_release(ESP_BT_MODE_BTDM)` per recuperare la RAM BT |
| `ESP3D_UART_EXT_FEATURE` | `origin` / `target` del messaggio RX impostati a `uart_ext` quando quel client è il client di output attivo |
| `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` | Forza `authentication_level = admin` su tutti i messaggi RX in ingresso |
| `TARGET_IS_NONE` | Salta la lettura NVS di `swap_rx_tx`; `getInitCommand()` restituisce `""` (handshake ignorato) |
| `CONFIG_UART_ISR_IN_IRAM` | Imposta `ESP_INTR_FLAG_IRAM` per l'ISR del driver UART, per evitare blocchi da cache-miss durante le operazioni di flash |

---

## Integrazione con altri moduli

```mermaid
graph TD
    SC["ESP3DSerialClient"] -->|"process(msg)"| CMD["esp3dCommands\nsmistamento RX"]
    SC -->|uart_write_bytes| CNC["Controllore CNC\nFluidNC / grbl / grblHAL"]
    CNC -->|UART RX| SC

    SC -->|set_value| VAL["ESP3DValues\nconnection_status\nserver_status"]
    VAL --> UI["UIManager / Screen callbacks\nvisualizzazione stato connessione"]

    SC -->|getInitCommand\nresetStartupCommandsSent\nsendPingCommand| GCODEHANDLER["ESP3DGCodeHandlerService"]
    GCODEHANDLER -->|risposte analizzate| GCODEHOST["ESP3DGCodeHostService\nstreaming / controllo del flusso"]

    SETTINGS["ESP3DSettings NVS"] -->|baud_rate\nswap_rx_tx| SC

    CMD -->|smistamento| RENDER["ESP3DRenderingClient"]
    CMD -->|smistamento| GCODEHANDLER

    style SC fill:#4a90d9,color:#fff
```

| Collaboratore | Interazione |
|---|---|
| [`esp3d_core.md`](esp3d_core.md) — `ESP3DClient` | Classe base — code di messaggi a doppia deque, factory dei messaggi (`newMsg`, `setDataContent`, `deleteMsg`), helper per i mutex, accodamento con priorità |
| [`esp3d_commands.md`](esp3d_commands.md) — `ESP3DCommands` | `process(msg)` chiamata per ogni messaggio RX estratto dalla deque; `getOutputClient()` verificato per decidere l'instradamento e il filtraggio del rumore |
| [`gcode_host.md`](gcode_host.md) — `ESP3DGCodeHandlerService` | `getInitCommand()`, `sendPingCommand()`, `resetStartupCommandsSent()` — hook specifici del firmware di destinazione |
| [`values.md`](values.md) — `ESP3DValues` | `set_value(connection_status / server_status)` per il feedback dell'interfaccia; overload `get_value()` thread-safe utilizzato dal task RX |
| `ESP3DSettings` | `readUint32(esp3d_baud_rate)`, `readByte(esp3d_swap_rx_tx)` da NVS in `loadSettings()` |
| `ESP3DRenderingClient` | Riceve le risposte CNC quando la seriale è il client di output (destinatario del messaggio = `all_clients`) |
| [`bluetooth_serial`](bluetooth_serial.md) | Modulo di trasporto gemello — stessa base `ESP3DClient` e stesso modello di stato della connessione |
| [`socket_client.md`](socket_client.md) | Modulo di trasporto gemello — stessa base `ESP3DClient` e stesso modello di stato della connessione |
| [`usb_serial.md`](usb_serial.md) | Modulo di trasporto gemello — stessa base `ESP3DClient` e stesso modello di stato della connessione |
| [`gcode_host.md`](gcode_host.md) | Dettagli del controllo di flusso in streaming, meccanismo del limite dei messaggi in volo e sequenza dei comandi di avvio |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Panoramica complessiva dell'integrazione con il firmware CNC |
| [`Communication_Transports.md`](Communication_Transports.md) | Modulo genitore — tutti e quattro i moduli di trasporto nel contesto |

---

## Istanza globale

```cpp
// esp3d_serial_client.cpp — definition
ESP3DSerialClient serialClient;

// esp3d_serial_client.h — declaration for other translation units
extern ESP3DSerialClient serialClient;
```

`serialClient` è un singleton a livello di file. Gli altri moduli (host GCode, dispatcher dei comandi, schermata delle impostazioni dell'interfaccia) lo referenziano tramite la dichiarazione `extern`. Il singleton di configurazione della scheda `esp3dSerialConfig` è definito nello stesso file `.cpp` e viene passato al client tramite `configure(&esp3dSerialConfig)` dentro `loadSettings()`.
